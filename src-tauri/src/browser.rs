//! Downloads the pages of the site being scanned with the app's own browser engine.
//!
//! Many sites sit behind a guard that tells browsers from other programs by how they
//! connect, not by the name they give. The app's plain downloader is "another program" to
//! such a guard: it is slowed down or shut out after a hundred pages or so, at a speed a
//! visitor's browser never gets into trouble for. So, for the site being scanned, pages,
//! style sheets and link checks are asked for by a browser window nobody sees. To the site
//! this is what it is: a browser asking for one page at a time, under the same speed limit.
//!
//! How it works and what keeps it safe:
//! - The window opens the site's robots.txt, so it stands at the site's address and may ask
//!   for the site's pages. It never shows a page: whatever comes back as a web page there is
//!   stopped before any of its scripts can run. Pages are fetched as text and handed to the
//!   page checker, exactly like the downloader does.
//! - The window is never shown, cannot be given the keyboard, has no taskbar button, opens
//!   no pop-ups, downloads nothing, and refuses every permission. It keeps nothing: a
//!   private profile, gone when the window closes. It gets none of the app's commands.
//! - Anything it cannot do (an address on another website, a failed request) falls back to
//!   the plain downloader. Scans that use a saved sign-in use the plain downloader only.
//!
//! Some sites ask every visitor to prove they are a person (a "verifying your connection"
//! page, a box to tick). The scan never answers that itself. It stops, and when someone
//! presses "Open the check", this same window comes on the screen at the page that asked.
//! That person passes the check by hand, presses Done, and the window goes back out of
//! sight. The pass the site gave stays in the window, so the scan carries on from there,
//! at the same speed limit. While the window is on the screen the site's page runs as it
//! does in any browser.

use crate::net::{FetchResult, LinkStatus, Net};
use crate::App;
use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const WINDOW: &str = "pagefetch";
static NEXT: AtomicU64 = AtomicU64::new(1);
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_TEXT: usize = 6 * 1024 * 1024;
/// Words and code that pages asking "are you a person?" use (as JavaScript). Only looked
/// at on a refusal (403, 429, 503) that is a web page.
const CHECK_PAGE: &str = r"/challenge-platform|cf-chl|_cf_chl_opt|cf-turnstile|captcha|px-captcha|datadome|perimeterx|verify(ing)? (that )?you are (a )?human|verifying your connection|are you a robot|press (and|&) hold|just a moment\.\.\./i";

/// The site the window stands at, and the window's name.
pub struct Site {
    /// The address that was asked for (it may send visitors on to `origin`).
    asked: String,
    origin: String,
    /// The window's name. Empty = no window could be opened for this address.
    label: String,
    /// The window is on the screen for a person to pass a check in.
    shown: std::sync::atomic::AtomicBool,
    /// No page was downloaded through the window yet.
    first: std::sync::atomic::AtomicBool,
}

/// Runs before anything else in the window. No message boxes; and a web page that comes
/// back where robots.txt was asked for is stopped before its scripts can run.
const QUIET: &str = r#"(function () {
  try {
    // A person is passing the site's check in this window: the page works as in any browser.
    if (sessionStorage.getItem('__sitescanPerson') === '1') return;
    window.alert = function () {};
    window.confirm = function () { return false; };
    window.prompt = function () { return null; };
    window.print = function () {};
    window.open = function () { return null; };
    if (/^https?:$/.test(location.protocol) && document.contentType !== 'text/plain') window.stop();
  } catch (x) {}
})();"#;

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    status: u16,
    #[serde(default)]
    url: String,
    #[serde(default, rename = "type")]
    content_type: String,
    #[serde(default)]
    retry: String,
    /// The answer is a page that asks the visitor to prove they are a person.
    #[serde(default)]
    check: bool,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    len: usize,
    #[serde(default)]
    error: Option<String>,
    /// How long the request took (set here, not by the window), in milliseconds.
    #[serde(skip)]
    ms: u64,
}

fn origin_of(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    matches!(u.scheme(), "http" | "https").then(|| u.origin().ascii_serialization())
}

/// A site may have pages at a few addresses (www.example.com and shop.example.com). Each one
/// gets its own window, up to this many.
const MAX_SITES: usize = 4;

/// Sets the site whose pages the browser engine downloads (`None` = close the windows).
/// Answers with the site the window stands at: the one asked for, or the one its address
/// leads to (example.com -> www.example.com). None = no window.
#[tauri::command]
pub async fn browser_site(app: AppHandle, origin: Option<String>) -> Result<Option<String>, String> {
    let state = app.state::<App>();
    let mut sites = state.browser.lock().await;
    sites.clear();
    close(&app);
    let Some(wanted) = origin.as_deref().and_then(origin_of) else { return Ok(None) };
    let Some(site) = open(&app, &wanted).await? else { return Ok(None) };
    let at = site.origin.clone();
    sites.push(site);
    Ok(Some(at))
}

/// A page of the scan is at another address than the first window stands at (a shop on its
/// own subdomain): that address gets a window of its own, once. Only while a scan uses the
/// browser engine at all.
async fn also(app: &AppHandle, url: &str) {
    let Some(wanted) = origin_of(url) else { return };
    let state = app.state::<App>();
    let mut sites = state.browser.lock().await;
    if sites.is_empty() || sites.len() >= MAX_SITES || sites.iter().any(|s| s.asked == wanted || s.origin == wanted) {
        return;
    }
    let site = match open(app, &wanted).await {
        Ok(Some(s)) => s,
        // No window for it: remembered, so it is not tried again for every page.
        _ => Site { asked: wanted.clone(), origin: wanted, label: String::new(), shown: false.into(), first: false.into() },
    };
    sites.push(site);
}

/// Opens the hidden window for one address. None = it may not be shown, or did not open.
async fn open(app: &AppHandle, wanted: &str) -> Result<Option<Site>, String> {
    let app = app.clone();
    let wanted = wanted.to_string();
    let target = crate::signin::web(&format!("{wanted}/robots.txt"))?;
    if !crate::signin::may_show(&target) {
        return Ok(None);
    }
    let label = format!("{WINDOW}-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut build = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(target))
        .title("Site Accessibility Scanner is downloading pages")
        .incognito(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .inner_size(400.0, 300.0)
        .on_navigation(crate::signin::may_show)
        .on_download(|_, e| !matches!(e, DownloadEvent::Requested { .. }))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .initialization_script(QUIET);
    #[cfg(windows)]
    if let Some(main) = app.get_webview_window("main") {
        build = build.owner(&main).map_err(|e| e.to_string())?;
    }
    let win = build.build().map_err(|e| e.to_string())?;
    // Closing the window while a person check is on the screen means the same as Done.
    let handle = app.clone();
    win.on_window_event(move |e| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                let _ = browser_person_done(handle.clone()).await;
                let _ = tauri::Emitter::emit_to(&handle, "main", "person-done", ());
            });
        }
    });
    // Where does the window stand? Usually at the site asked for. An address that sends
    // visitors on (example.com -> www.example.com) leaves it at that other site: wait a
    // moment for such a move to finish, then take the site it is at.
    let started = Instant::now();
    let mut at_other: Option<(String, Instant)> = None;
    let stands_at = loop {
        let at = crate::tool::ask(&win, "location.origin".into(), Duration::from_secs(3)).await;
        match at.as_deref().map(serde_json::from_str::<String>) {
            Some(Ok(o)) if o == wanted => break o,
            Some(Ok(o)) if o.starts_with("http") => match &at_other {
                Some((seen, since)) if *seen == o => {
                    if since.elapsed() > Duration::from_secs(2) {
                        break o;
                    }
                }
                _ => at_other = Some((o, Instant::now())),
            },
            _ => {}
        }
        if started.elapsed() > OPEN_TIMEOUT {
            let _ = win.destroy();
            return Ok(None);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    Ok(Some(Site { asked: wanted, origin: stands_at, label, shown: false.into(), first: true.into() }))
}

/// The window, if it stands at this address's site.
async fn window_for(app: &AppHandle, url: &str) -> Option<WebviewWindow> {
    let state = app.state::<App>();
    let sites = state.browser.lock().await;
    let origin = origin_of(url)?;
    let s = sites.iter().find(|s| s.origin == origin && !s.label.is_empty())?;
    app.get_webview_window(&s.label)
}

/// The same page at the site the window stands at, when this address is at the site that
/// was asked for and sent the window on to another one.
async fn moved_to(app: &AppHandle, url: &str) -> Option<String> {
    let origin = origin_of(url)?;
    let state = app.state::<App>();
    let sites = state.browser.lock().await;
    let s = sites.iter().find(|s| s.asked == origin && s.origin != origin && !s.label.is_empty())?;
    let mut u = url::Url::parse(url).ok()?;
    let to = url::Url::parse(&s.origin).ok()?;
    u.set_scheme(to.scheme()).ok()?;
    u.set_host(to.host_str()).ok()?;
    u.set_port(to.port()).ok()?;
    Some(u.into())
}

/// One request from inside the window. `body`: "page" (text if it is a web page), "text"
/// (text always) or "none". None = the window could not do it.
async fn request(win: &WebviewWindow, method: &str, url: &str, body: &str) -> Option<Answer> {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let js = format!(
        r#"(function () {{
  var k = 'r{id}', want = {body};
  window.__ssf = window.__ssf || {{}};
  var put = function (v) {{ try {{ window.__ssf[k] = JSON.stringify(v); }} catch (e) {{ window.__ssf[k] = '{{"error":"unreadable"}}'; }} }};
  try {{
    fetch({url}, {{ method: {method}, credentials: 'include', redirect: 'follow' }}).then(function (r) {{
      var out = {{ status: r.status, url: r.url, type: r.headers.get('content-type') || '', retry: r.headers.get('retry-after') || '' }};
      var html = /html/i.test(out.type) || !out.type;
      // "Prove you are a person": a refusal that says so in a header, or in the page it sends.
      var refused = r.status === 403 || r.status === 429 || r.status === 503;
      if (refused && /challenge/i.test(r.headers.get('cf-mitigated') || '')) out.check = true;
      if (want === 'none' || (want === 'page' && !html && !refused)) {{ try {{ r.body && r.body.cancel(); }} catch (e) {{}} put(out); return; }}
      return r.text().then(function (t) {{
        if (refused && html && {CHECK_PAGE}.test(t.slice(0, 200000))) out.check = true;
        out.len = t.length; out.text = t.length > {MAX_TEXT} ? (want === 'page' ? t.slice(0, {MAX_TEXT}) : null) : t; put(out);
      }});
    }}).catch(function (e) {{ put({{ error: String(e && e.message || e) }}); }});
  }} catch (e) {{ put({{ error: String(e && e.message || e) }}); }}
  return 'started';
}})()"#,
        body = serde_json::to_string(body).ok()?,
        url = serde_json::to_string(url).ok()?,
        method = serde_json::to_string(method).ok()?,
    );
    crate::tool::ask(win, js, Duration::from_secs(10)).await?;
    let take = format!("(function () {{ var v = window.__ssf && window.__ssf.r{id}; if (typeof v !== 'string') return '~'; delete window.__ssf.r{id}; return v; }})()");
    let started = Instant::now();
    let mut silent = 0;
    while started.elapsed() < ANSWER_TIMEOUT {
        tokio::time::sleep(Duration::from_millis(60)).await;
        match crate::tool::ask(win, take.clone(), Duration::from_secs(5)).await.as_deref().map(serde_json::from_str::<String>) {
            Some(Ok(text)) if text == "~" => silent = 0,
            Some(Ok(text)) => {
                let a = serde_json::from_str::<Answer>(&text).ok()?;
                return a.error.is_none().then_some(a);
            }
            _ => {
                silent += 1;
                if silent >= 3 {
                    return None; // the window is gone
                }
            }
        }
    }
    None
}

/// A request under the speed limit. "Too many requests" pauses the whole site and is tried
/// again, like the plain downloader does.
async fn send(app: &AppHandle, net: &Net, method: &str, url: &str, body: &str, spare: bool) -> Option<Answer> {
    let mut wait = 5u64;
    for attempt in 0..4 {
        let win = window_for(app, url).await?;
        net.turn(url, spare).await;
        // Timed from here: the wait for a turn under the speed limit is not the site's time.
        let asked = Instant::now();
        let mut a = request(&win, method, url, body).await?;
        a.ms = asked.elapsed().as_millis() as u64;
        if (a.status == 429 || a.status == 503) && attempt < 3 {
            let after = a.retry.trim().parse::<u64>().unwrap_or(wait).min(300);
            net.pushed_back(url, Duration::from_secs(after)).await;
            wait *= 3;
            continue;
        }
        if a.status != 429 && a.status != 503 {
            net.answered_well().await;
        }
        return Some(a);
    }
    None
}

/// A page of the site. None = not this window's site, or it could not be done here.
pub async fn page(app: &AppHandle, net: &Net, url: &str) -> Option<FetchResult> {
    // The address asked for sends visitors on to the one the window stands at (example.com ->
    // www.example.com): the page is asked for there, by the window. The plain downloader would
    // follow the same move, but a site's guard may refuse it, and the scan would end at once.
    let moved = moved_to(app, url).await;
    let url = moved.as_deref().unwrap_or(url);
    also(app, url).await;
    let a = send(app, net, "GET", url, "page", false).await?;
    if a.check {
        // Not a page of the site: the site wants a person to prove they are one first.
        return Some(FetchResult { status: a.status, final_url: url.into(), content_type: a.content_type, bytes: 0, html: None, error: Some("check".into()), cookies: vec![], ms: a.ms });
    }
    let final_url = if a.url.is_empty() { url.to_string() } else { a.url };
    let mut cookies = vec![];
    // The first page: its cookies as its headers give them (see Net::header_cookies). They
    // go first, so they win over what the window says about the same cookie.
    let first = {
        let state = app.state::<App>();
        let sites = state.browser.lock().await;
        let origin = origin_of(url).unwrap_or_default();
        sites.iter().find(|s| s.origin == origin).is_some_and(|s| s.first.swap(false, Ordering::Relaxed))
    };
    if first && (200..300).contains(&a.status) {
        cookies = net.header_cookies(url).await;
    }
    if let Some(win) = window_for(app, url).await {
        cookies.extend(cookie_facts(win, &final_url).await);
    }
    Some(FetchResult { status: a.status, final_url, content_type: a.content_type, bytes: a.len, html: a.text, error: None, cookies, ms: a.ms })
}

/// The cookies the site has set in the window so far, as the plain downloader reports them:
/// "name|secure|httponly|samesite=lax|persistent", never the value. No script of the site
/// runs in the window, so every cookie in it was set by one of the site's answers.
async fn cookie_facts(win: WebviewWindow, url: &str) -> Vec<String> {
    let Ok(u) = url::Url::parse(url) else { return vec![] };
    // Reading the cookies must not happen on the window's own thread.
    let got = tauri::async_runtime::spawn_blocking(move || win.cookies_for_url(u).unwrap_or_default()).await.unwrap_or_default();
    got.iter()
        .filter(|c| !c.name().is_empty())
        .map(|c| {
            let mut out = vec![c.name().to_string()];
            if c.secure() == Some(true) {
                out.push("secure".into());
            }
            if c.http_only() == Some(true) {
                out.push("httponly".into());
            }
            if let Some(s) = c.same_site() {
                out.push(format!("samesite={}", s.to_string().to_ascii_lowercase()));
            }
            if c.max_age().is_some() || c.expires().is_some_and(|e| e.is_datetime()) {
                out.push("persistent".into());
            }
            out.join("|")
        })
        .collect()
}

/// A style sheet or other small text file of the site.
pub async fn text(app: &AppHandle, net: &Net, url: &str, spare: bool) -> Option<Option<String>> {
    let a = send(app, net, "GET", url, "text", spare).await?;
    Some(if (200..300).contains(&a.status) { a.text.filter(|t| t.len() <= 3 * 1024 * 1024) } else { None })
}

/// Does this address of the site answer? (A link check.)
pub async fn probe(app: &AppHandle, net: &Net, url: &str) -> Option<LinkStatus> {
    let mut a = send(app, net, "HEAD", url, "none", true).await?;
    // Many servers refuse HEAD; ask again with GET before calling it broken.
    if a.status >= 400 {
        a = send(app, net, "GET", url, "none", true).await?;
    }
    if a.status == 403 || a.status == 999 || a.status == 429 {
        return Some(LinkStatus { url: url.into(), status: 200, note: Some(format!("answered {} (blocks link checkers)", a.status)) });
    }
    Some(LinkStatus { url: url.into(), status: a.status, note: None })
}

/// "Open the check": brings the window on the screen at the page that asked for a check, so a
/// person can pass it. False if there is no window for that page's site.
#[tauri::command]
pub async fn browser_person_open(app: AppHandle, url: String) -> Result<bool, String> {
    let target = crate::signin::web(&url)?;
    let Some(win) = window_for(&app, target.as_str()).await else { return Ok(false) };
    {
        let state = app.state::<App>();
        let sites = state.browser.lock().await;
        if let Some(s) = sites.iter().find(|s| s.label == win.label()) {
            s.shown.store(true, Ordering::Relaxed);
        }
    }
    // The page must work as in any browser for the person: the window's guard stands aside.
    crate::tool::ask(&win, "sessionStorage.setItem('__sitescanPerson', '1'); 'ok'".into(), Duration::from_secs(5)).await.ok_or("The window did not answer.")?;
    win.navigate(target).map_err(|e| e.to_string())?;
    let host = url::Url::parse(&url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
    let _ = win.set_title(&format!("{host}: pass any check this page shows, then press Done in Site Accessibility Scanner."));
    if crate::quiet_windows() {
        crate::show_quietly(&win);
    } else {
        let _ = win.set_skip_taskbar(false);
        let _ = win.set_focusable(true);
        let _ = win.set_decorations(true);
        let _ = win.set_size(tauri::LogicalSize::new(1100.0, 820.0));
        let _ = win.center();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(true)
}

/// Done (or the window was closed): the window goes back out of sight, and back to standing
/// at the site's robots.txt with its guard on. The pass the site gave stays in it.
#[tauri::command]
pub async fn browser_person_done(app: AppHandle) -> Result<(), String> {
    let (label, origin) = {
        let state = app.state::<App>();
        let sites = state.browser.lock().await;
        // The window a person was shown; none marked (an older caller): the first one.
        match sites.iter().find(|s| s.shown.swap(false, Ordering::Relaxed)).or(sites.first()) {
            Some(s) if !s.label.is_empty() => (s.label.clone(), s.origin.clone()),
            _ => return Ok(()),
        }
    };
    let Some(win) = app.get_webview_window(&label) else { return Ok(()) };
    crate::hide_for_sure(&win);
    let _ = win.set_focusable(false);
    let _ = win.set_skip_taskbar(true);
    let _ = crate::tool::ask(&win, "sessionStorage.removeItem('__sitescanPerson'); 'ok'".into(), Duration::from_secs(5)).await;
    let back = crate::signin::web(&format!("{origin}/robots.txt"))?;
    win.navigate(back).map_err(|e| e.to_string())?;
    // Wait until it stands at the site again, so the next request goes out from there.
    let started = Instant::now();
    while started.elapsed() < OPEN_TIMEOUT {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let at = crate::tool::ask(&win, "location.origin + '|' + location.pathname + '|' + document.readyState".into(), Duration::from_secs(3)).await;
        if let Some(Ok(v)) = at.as_deref().map(serde_json::from_str::<String>) {
            if v.starts_with(&format!("{origin}|/robots.txt|")) && !v.ends_with("loading") {
                break;
            }
        }
    }
    Ok(())
}

/// Link checks: addresses of the window's site go through the window, the others through
/// the plain downloader.
pub async fn links(app: &AppHandle, net: &Net, urls: Vec<String>, concurrency: usize) -> Vec<LinkStatus> {
    use futures::stream::{self, StreamExt};
    stream::iter(urls)
        .map(|u| async move {
            match probe(app, net, &u).await {
                Some(s) => s,
                None => net.probe(&u).await,
            }
        })
        .buffer_unordered(concurrency.clamp(1, 16))
        .collect()
        .await
}

/// Closes the window (the scan ended, or the app's own window is going away).
pub fn close(app: &AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(WINDOW) {
            let _ = w.destroy();
        }
    }
}
