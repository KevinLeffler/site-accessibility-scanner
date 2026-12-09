//! Sign-in window. The person signs in to a website in a separate window of this
//! app, so that a scan can also check the pages behind the login.
//!
//! What keeps this safe:
//! - The password is typed into the website itself. Nothing here reads the page.
//! - The window shows a website, so it gets none of the app's commands: Tauri
//!   refuses every command that comes from an address that is not the app's own,
//!   and no capability names these windows.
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
}

/// What pressing Done (or closing the window) led to.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// "proven": saved, and the app can tell when it ends. "unsure": saved, but the page
    /// looks the same to everyone. "failed": the downloader cannot reach the page even with
    /// the cookies. "nocookies": the site gave the window nothing to remember it by.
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

fn web(url: &str) -> Result<Url, String> {
    let u = Url::parse(url.trim()).map_err(|_| "That is not a web address.".to_string())?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() || url.len() > 2000 {
        return Err("That is not a web address.".into());
    }
    Ok(u)
}

/// The sign-in window may only show websites: never the app's own pages, files or scripts-as-addresses.
fn may_show(u: &Url) -> bool {
    match u.scheme() {
        "http" | "https" => !matches!(u.host_str(), Some("tauri.localhost" | "ipc.localhost" | "asset.localhost")),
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

/// The cookies that belong to these sites, as lines the downloader can take.
fn lines(cookies: &[Cookie<'static>], hosts: &[String]) -> Vec<net::CookieLine> {
    let mut out = Vec::new();
    for c in cookies {
        let Some(domain) = c.domain() else { continue };
        let plain = domain.trim_start_matches('.').to_ascii_lowercase();
        if plain.is_empty() || !hosts.iter().any(|h| related(&bare(&plain), h)) {
            continue;
        }
        // The address only says which site the cookie is for. https lets "Secure" cookies in too.
        let Ok(url) = Url::parse(&format!("https://{plain}/")) else { continue };
        let mut line = format!("{}={}; Path={}", c.name(), c.value(), c.path().unwrap_or("/"));
        // A leading dot means the cookie is also for sub-sites; without it, for that one name only.
        if domain.starts_with('.') {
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
    out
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
    let _ = win.hide();
    let _ = win.navigate(blank());
}

/// Every cookie in the sign-in profile. Uses the sign-in window if there is one (shown or
/// put away). After a restart there is none yet: then a window nobody sees is opened on an
/// empty page and closed again, which finds the cookies the site asked to be kept.
async fn profile_cookies(app: &AppHandle) -> Result<Vec<Cookie<'static>>, String> {
    let state = app.state::<App>();
    let _one_at_a_time = state.signin_lock.lock().await;
    let (win, temp) = match app.get_webview_window(WINDOW) {
        Some(w) => (w, false),
        None => {
            let w = base(app, READER, blank()).visible(false).skip_taskbar(true).focused(false).build().map_err(|e| e.to_string())?;
            (w, true)
        }
    };
    let out = read_cookies(&win).await;
    if temp {
        let _ = win.destroy();
    }
    out
}

/// Reading cookies waits on the window's own thread, so it must not run on that thread.
async fn read_cookies(win: &WebviewWindow) -> Result<Vec<Cookie<'static>>, String> {
    let w = win.clone();
    tauri::async_runtime::spawn_blocking(move || w.cookies().map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

fn same_page(a: &str, b: &Url) -> bool {
    let Ok(a) = Url::parse(a) else { return false };
    bare(a.host_str().unwrap_or("")) == bare(b.host_str().unwrap_or("")) && a.path().trim_end_matches('/') == b.path().trim_end_matches('/')
}

/// The sign-in window, if the person can see it right now.
fn shown(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW).filter(|w| w.is_visible().unwrap_or(false))
}

/// Saves the sign-in the window holds right now, then puts the window away.
async fn finish(app: &AppHandle) -> Result<Outcome, String> {
    let win = shown(app).ok_or("The sign-in window is not open.")?;
    let page = win.url().map_err(|e| e.to_string())?;
    let typed = app.state::<App>().signin_for.lock().unwrap().take();
    let all = read_cookies(&win).await;
    put_away(&win);
    let all = all?;
    let mut hosts: Vec<String> = Vec::new();
    for h in [page.host_str().map(bare), typed].into_iter().flatten() {
        if !h.is_empty() && !hosts.contains(&h) {
            hosts.push(h);
        }
    }
    let mut list = load(app);
    list.retain(|s| !s.hosts.iter().any(|h| hosts.contains(h)));
    let mine = lines(&all, &hosts);
    if !matches!(page.scheme(), "http" | "https") || mine.is_empty() {
        store(app, &list)?;
        return Ok(Outcome { result: "nocookies", saved: None });
    }
    // Ask for the page twice: as the signed-in visitor, and as a stranger.
    let got = |r: &Option<(u16, String)>| matches!(r, Some((s, u)) if (200..300).contains(s) && same_page(u, &page));
    let with = net::Net::look(page.as_str(), &mine).await;
    if !got(&with) {
        store(app, &list)?;
        return Ok(Outcome { result: "failed", saved: None });
    }
    let proven = !got(&net::Net::look(page.as_str(), &[]).await);
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let saved = Saved { hosts, page: page.to_string(), at, proven };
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
    if let Some(w) = app.get_webview_window(WINDOW) {
        w.navigate(target).map_err(|e| e.to_string())?;
        let _ = w.set_title(&title);
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let win = base(&app, WINDOW, target)
        .title(title)
        .inner_size(1100.0, 820.0)
        .center()
        .build()
        .map_err(|e| e.to_string())?;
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
    let mine = lines(&profile_cookies(&app).await?, &saved.hosts);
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
