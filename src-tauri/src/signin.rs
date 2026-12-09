//! Sign-in window. The person signs in to a website in a separate window of this
//! app, so that a scan can also check the pages behind the login.
//!
//! What keeps this safe:
//! - The password is typed into the website itself. Nothing here reads the page.
//! - The window shows a website, so it gets none of the app's commands. Tauri
//!   refuses every command that comes from an address that is not the app's own.
//!   And every command needs a permission that only the app's own window has
//!   (build.rs, capabilities/default.json), so the app's own page shown in a
//!   frame inside this window gets none either.
//! - Its cookies live in their own browser profile, apart from the app's own
//!   window and from the frame that checks pages. Only the cookies of the one
//!   site being scanned are copied to the downloader, and only for that scan.
//! - What this code writes to disk is the site's name and one page address.
//!   Never a cookie, never a password.
//!
//! The window is never closed while the app runs, only put away (hidden, on an empty
//! page). Many sites sign people in with a cookie that lasts "until the browser
//! closes", and closing the profile's last window is exactly that.

use crate::{net, App};
use serde::{Deserialize, Serialize};
use tauri::webview::{Cookie, DownloadEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use url::Url;

pub const WINDOW: &str = "signin";
pub const READER: &str = "signin-reader";
const PROFILE: [u8; 16] = *b"sitescan-sign-in";
const FILE: &str = "signin.json";

/// A sign-in the person saved. No secrets: the cookies stay in the browser profile.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    /// Site names this sign-in is for, without "www." (the address typed, and where it led).
    pub hosts: Vec<String>,
    /// The page the window was showing when the person pressed Done.
    pub page: String,
    /// When it was saved, in seconds since 1970.
    pub at: u64,
    /// Only a signed-in visitor gets `page`, so the app can tell when the sign-in ends.
    pub proven: bool,
    /// Where a visitor who is not signed in ends up when asking for `page` (the sign-in page).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate: Option<String>,
}

/// What pressing Done (or closing the window) led to.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// "proven": saved, and the app can tell when it ends. "unsure": saved, but the page
    /// looks the same to everyone. "failed": the downloader cannot reach the page even with
    /// the cookies. "elsewhere": the window was on another website than the one asked for.
    /// "nocookies": the site gave the window nothing to remember it by.
    pub result: &'static str,
    pub saved: Option<Saved>,
}

fn bare(host: &str) -> String {
    let h = host.trim_start_matches('.').to_ascii_lowercase();
    h.strip_prefix("www.").map(str::to_string).unwrap_or(h)
}

/// The same site, a sub-site of it, or the site it is a sub-site of.
fn related(a: &str, b: &str) -> bool {
    a == b || a.ends_with(&format!(".{b}")) || b.ends_with(&format!(".{a}"))
}

pub fn web(url: &str) -> Result<Url, String> {
    let u = Url::parse(url.trim()).map_err(|_| "That is not a web address.".to_string())?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() || url.len() > 2000 {
        return Err("That is not a web address.".into());
    }
    Ok(u)
}

/// The sign-in window may only show websites: never the app's own pages, files or scripts-as-addresses.
pub fn may_show(u: &Url) -> bool {
    match u.scheme() {
        "http" | "https" => {
            let host = u.host_str().unwrap_or("").trim_end_matches('.').to_ascii_lowercase();
            !["tauri.localhost", "ipc.localhost", "asset.localhost"].iter().any(|own| host == *own || host.ends_with(&format!(".{own}")))
        }
        "about" => true,
        _ => false,
    }
}

fn load(app: &AppHandle) -> Vec<Saved> {
    app.state::<App>().store.read(FILE).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn store(app: &AppHandle, list: &[Saved]) -> Result<(), String> {
    app.state::<App>().store.write(FILE, &serde_json::to_string_pretty(list).map_err(|e| e.to_string())?)
}

/// The cookies of these sites, as lines the downloader can take.
///
/// The cookie list does not say whether a cookie is for one site name only or also for its
/// sub-sites (the leading dot that marks it is hidden). So the browser itself is asked:
/// would you send this cookie to a made-up sub-site? Only then is it handed on as shared.
///
/// Reading cookies waits on the window's own thread, so this runs on a worker thread.
async fn site_lines(win: &WebviewWindow, hosts: &[String]) -> Result<Vec<net::CookieLine>, String> {
    let w = win.clone();
    let hosts = hosts.to_vec();
    let work = move || -> Result<Vec<net::CookieLine>, String> {
        let mut out = Vec::new();
        for c in w.cookies().map_err(|e| e.to_string())? {
            let Some(domain) = c.domain() else { continue };
            let plain = domain.trim_start_matches('.').to_ascii_lowercase();
            if plain.is_empty() || !hosts.iter().any(|h| related(&bare(&plain), h)) {
                continue;
            }
            // The address only says which site the cookie is for. https lets "Secure" cookies in too.
            let Ok(url) = Url::parse(&format!("https://{plain}/")) else { continue };
            let path = c.path().filter(|p| p.starts_with('/')).unwrap_or("/");
            // An IP address has no sub-sites: the made-up name does not parse, so it stays unshared.
            let shared = Url::parse(&format!("https://sitescan-probe.{plain}{path}"))
                .ok()
                .filter(|u| u.host_str().is_some_and(|h| h.starts_with("sitescan-probe.")))
                .and_then(|u| w.cookies_for_url(u).ok())
                .is_some_and(|sent| sent.iter().any(|x| x.name() == c.name() && x.value() == c.value()));
            let mut line = format!("{}={}; Path={}", c.name(), c.value(), path);
            if shared {
                line.push_str(&format!("; Domain={plain}"));
            }
            if c.secure().unwrap_or(false) {
                line.push_str("; Secure");
            }
            if c.http_only().unwrap_or(false) {
                line.push_str("; HttpOnly");
            }
            out.push((line, url));
        }
        Ok(out)
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

fn base<'a>(app: &'a AppHandle, label: &str, url: Url) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .profile_identifier(PROFILE)
        .user_agent(net::USER_AGENT)
        .on_navigation(may_show)
        // Nothing is saved to the computer from this window.
        .on_download(|_, e| !matches!(e, DownloadEvent::Requested { .. }))
}

fn blank() -> Url {
    Url::parse("about:blank").expect("about:blank")
}

/// Hides the sign-in window and empties it, without closing it (see the top of this file).
fn put_away(win: &WebviewWindow) {
    crate::hide_for_sure(win);
    let _ = win.navigate(blank());
}

/// The cookies the sign-in profile holds for these sites. Uses the sign-in window if there
/// is one (shown or put away). After a restart there is none yet: then a window nobody sees
/// is opened on an empty page and closed again, which finds the cookies the site asked to be kept.
async fn profile_lines(app: &AppHandle, hosts: &[String]) -> Result<Vec<net::CookieLine>, String> {
    let state = app.state::<App>();
    let _one_at_a_time = state.signin_lock.lock().await;
    let (win, temp) = match app.get_webview_window(WINDOW) {
        Some(w) => (w, false),
        None => {
            let w = base(app, READER, blank()).visible(false).skip_taskbar(true).focused(false).build().map_err(|e| e.to_string())?;
            (w, true)
        }
    };
    let out = site_lines(&win, hosts).await;
    if temp {
        let _ = win.destroy();
    }
    out
}

/// Every cookie of the profile, whatever site it is for (used to remove them one by one).
async fn read_cookies(win: &WebviewWindow) -> Result<Vec<Cookie<'static>>, String> {
    let w = win.clone();
    tauri::async_runtime::spawn_blocking(move || w.cookies().map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

/// The same page: same site, same path, and the same part after "?" (some sites tell
/// their pages apart only there).
fn same_page(a: &str, b: &Url) -> bool {
    let Ok(a) = Url::parse(a) else { return false };
    bare(a.host_str().unwrap_or("")) == bare(b.host_str().unwrap_or("")) && a.path().trim_end_matches('/') == b.path().trim_end_matches('/') && a.query().unwrap_or("") == b.query().unwrap_or("")
}

/// The address to keep and to ask for again later: never the part after "#", and not the
/// part after "?" when it looks like it carries a secret (a session or a one-time code).
fn keepable(page: &Url) -> Url {
    let mut u = page.clone();
    u.set_fragment(None);
    let secret = u.query_pairs().any(|(k, _)| {
        let k = k.to_ascii_lowercase();
        ["token", "session", "sid", "auth", "key", "code", "ticket", "nonce", "sig", "secret", "pass"].iter().any(|w| k.contains(w))
    });
    if secret {
        u.set_query(None);
    }
    u
}

/// The sign-in window, if the person can see it right now.
fn shown(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW).filter(|w| w.is_visible().unwrap_or(false))
}

/// Saves the sign-in the window holds right now, then puts the window away.
/// An earlier sign-in for the site is only replaced when the new one is saved.
async fn finish(app: &AppHandle) -> Result<Outcome, String> {
    let win = shown(app).ok_or("The sign-in window is not open.")?;
    let shown_page = win.url().map_err(|e| e.to_string())?;
    let typed = app.state::<App>().signin_for.lock().unwrap().take();
    let page_host = shown_page.host_str().map(bare).unwrap_or_default();
    let web_page = matches!(shown_page.scheme(), "http" | "https") && !page_host.is_empty();
    // The sign-in is for the site that was asked for. Pressing Done on some other website
    // must not hand that website's cookies to scans of this one.
    let elsewhere = typed.as_ref().is_some_and(|t| !related(t, &page_host));
    let mut hosts: Vec<String> = Vec::new();
    for h in [Some(page_host), typed].into_iter().flatten() {
        if !h.is_empty() && !hosts.contains(&h) {
            hosts.push(h);
        }
    }
    let mine = if web_page && !elsewhere { site_lines(&win, &hosts).await } else { Ok(Vec::new()) };
    put_away(&win);
    let mine = mine?;
    if web_page && elsewhere {
        return Ok(Outcome { result: "elsewhere", saved: None });
    }
    if !web_page || mine.is_empty() {
        return Ok(Outcome { result: "nocookies", saved: None });
    }
    let page = keepable(&shown_page);
    // Ask for the page twice: as the signed-in visitor, and as a stranger.
    let got = |r: &Option<(u16, String)>| matches!(r, Some((s, u)) if (200..300).contains(s) && same_page(u, &page));
    if !got(&net::Net::look(page.as_str(), &mine).await) {
        return Ok(Outcome { result: "failed", saved: None });
    }
    // No answer for the stranger proves nothing: only a real answer that is another page does.
    let stranger = net::Net::look(page.as_str(), &[]).await;
    let proven = stranger.is_some() && !got(&stranger);
    let gate = stranger.filter(|_| proven).and_then(|(_, u)| Url::parse(&u).ok()).map(|u| keepable(&u).to_string());
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let saved = Saved { hosts: hosts.clone(), page: page.to_string(), at, proven, gate };
    let mut list = load(app);
    list.retain(|s| !s.hosts.iter().any(|h| hosts.contains(h)));
    list.push(saved.clone());
    store(app, &list)?;
    Ok(Outcome { result: if proven { "proven" } else { "unsure" }, saved: Some(saved) })
}

/// Opens the sign-in window on a website (or brings it to the front).
#[tauri::command]
pub async fn signin_open(app: AppHandle, url: String) -> Result<(), String> {
    let target = web(&url)?;
    let host = target.host_str().unwrap_or_default().to_string();
    *app.state::<App>().signin_for.lock().unwrap() = Some(bare(&host));
    let title = format!("Sign in to {host}. Then press Done in Site Accessibility Scanner.");
    let quiet = crate::quiet_windows();
    if let Some(w) = app.get_webview_window(WINDOW) {
        w.navigate(target).map_err(|e| e.to_string())?;
        let _ = w.set_title(&title);
        if quiet {
            crate::show_quietly(&w);
        } else {
            let _ = w.show();
            let _ = w.set_focus();
        }
        return Ok(());
    }
    let mut build = base(&app, WINDOW, target).title(title).inner_size(1100.0, 820.0);
    // A quiet test run: off the screen, never in front (see quiet_windows in main.rs).
    build = if quiet { build.visible(false).focused(false).skip_taskbar(true) } else { build.center() };
    let win = build.build().map_err(|e| e.to_string())?;
    if quiet {
        crate::show_quietly(&win);
    }
    // Closing the window with X means the same as Done: keep the sign-in, tell the main window.
    let handle = app.clone();
    win.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                let outcome = finish(&handle).await.ok();
                let _ = handle.emit_to("main", "signin-closed", outcome);
            });
        }
    });
    Ok(())
}

/// Done: keep the sign-in and close the window.
#[tauri::command]
pub async fn signin_done(app: AppHandle) -> Result<Outcome, String> {
    finish(&app).await
}

/// Cancel: put the window away and save nothing new.
#[tauri::command]
pub async fn signin_cancel(app: AppHandle) -> Result<(), String> {
    app.state::<App>().signin_for.lock().unwrap().take();
    if let Some(w) = app.get_webview_window(WINDOW) {
        put_away(&w);
    }
    Ok(())
}

/// Is the sign-in window on screen right now?
#[tauri::command]
pub fn signin_shown(app: AppHandle) -> bool {
    shown(&app).is_some()
}

/// The saved sign-ins (site names and dates only).
#[tauri::command]
pub fn signin_list(app: AppHandle) -> Vec<Saved> {
    load(&app)
}

/// Forgets every saved sign-in: empties the sign-in browser profile and the list.
#[tauri::command]
pub async fn signin_forget(app: AppHandle) -> Result<(), String> {
    app.state::<App>().net.set_cookies(&[]);
    store(&app, &[])?;
    let state = app.state::<App>();
    let _one_at_a_time = state.signin_lock.lock().await;
    let (win, temp) = match app.get_webview_window(WINDOW) {
        Some(w) => {
            put_away(&w);
            (w, false)
        }
        None => (base(&app, READER, blank()).visible(false).skip_taskbar(true).focused(false).build().map_err(|e| e.to_string())?, true),
    };
    let mut done = win.clear_all_browsing_data().map_err(|e| e.to_string());
    if done.is_err() {
        // An older browser part cannot clear everything at once: remove the cookies one by one.
        if let Ok(all) = read_cookies(&win).await {
            done = all.into_iter().try_for_each(|c| win.delete_cookie(c).map_err(|e| e.to_string()));
        }
    }
    if temp {
        let _ = win.destroy();
    }
    done
}

/// Start of a scan: the downloader drops every cookie it holds. With an address, the saved
/// sign-in for that site (if there is one) is put in. Returns that sign-in.
#[tauri::command]
pub async fn signin_use(app: AppHandle, url: Option<String>) -> Result<Option<Saved>, String> {
    app.state::<App>().net.set_cookies(&[]);
    let Some(url) = url else { return Ok(None) };
    let host = bare(web(&url)?.host_str().unwrap_or_default());
    let Some(saved) = load(&app).into_iter().find(|s| s.hosts.iter().any(|h| related(&host, h))) else { return Ok(None) };
    let mine = profile_lines(&app, &saved.hosts).await?;
    if mine.is_empty() {
        return Ok(None);
    }
    app.state::<App>().net.set_cookies(&mine);
    Ok(Some(saved))
}

/// The main window is going away: the sign-in windows must not stay behind on their own.
pub fn close_all(app: &AppHandle) {
    for label in [WINDOW, READER] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.destroy();
        }
    }
}
