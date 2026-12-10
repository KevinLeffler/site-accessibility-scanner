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

/// The site the window stands at, and the window's name.
pub struct Site {
    origin: String,
    label: String,
    /// No page was downloaded through the window yet.
    first: std::sync::atomic::AtomicBool,
}

/// Runs before anything else in the window. No message boxes; and a web page that comes
/// back where robots.txt was asked for is stopped before its scripts can run.
const QUIET: &str = r#"(function () {
  try {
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
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    len: usize,
    #[serde(default)]
    error: Option<String>,
}

fn origin_of(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    matches!(u.scheme(), "http" | "https").then(|| u.origin().ascii_serialization())
}

/// Sets the site whose pages the browser engine downloads (`None` = close the window).
/// Answers with the site the window stands at: the one asked for, or the one its address
/// leads to (example.com -> www.example.com). None = no window.
#[tauri::command]
pub async fn browser_site(app: AppHandle, origin: Option<String>) -> Result<Option<String>, String> {
    let state = app.state::<App>();
    let mut site = state.browser.lock().await;
    *site = None;
    close(&app);
    let Some(wanted) = origin.as_deref().and_then(origin_of) else { return Ok(None) };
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
    *site = Some(Site { origin: stands_at.clone(), label, first: true.into() });
    Ok(Some(stands_at))
}

/// The window, if it stands at this address's site.
async fn window_for(app: &AppHandle, url: &str) -> Option<WebviewWindow> {
    let state = app.state::<App>();
    let site = state.browser.lock().await;
    let s = site.as_ref()?;
    if origin_of(url)? != s.origin {
        return None;
    }
    app.get_webview_window(&s.label)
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
      if (want === 'none' || (want === 'page' && !html)) {{ try {{ r.body && r.body.cancel(); }} catch (e) {{}} put(out); return; }}
      return r.text().then(function (t) {{ out.len = t.length; out.text = t.length > {MAX_TEXT} ? (want === 'page' ? t.slice(0, {MAX_TEXT}) : null) : t; put(out); }});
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
        let a = request(&win, method, url, body).await?;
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
    let a = send(app, net, "GET", url, "page", false).await?;
    let final_url = if a.url.is_empty() { url.to_string() } else { a.url };
    let mut cookies = vec![];
    // The first page: its cookies as its headers give them (see Net::header_cookies). They
    // go first, so they win over what the window says about the same cookie.
    let first = {
        let state = app.state::<App>();
        let site = state.browser.lock().await;
        site.as_ref().is_some_and(|s| s.first.swap(false, Ordering::Relaxed))
    };
    if first && (200..300).contains(&a.status) {
        cookies = net.header_cookies(url).await;
    }
    if let Some(win) = window_for(app, url).await {
        cookies.extend(cookie_facts(win, &final_url).await);
    }
    Some(FetchResult { status: a.status, final_url, content_type: a.content_type, bytes: a.len, html: a.text, error: None, cookies })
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
