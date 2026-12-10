//! Checks another company's tool (a booking form, a chat box) in a real browser window.
//!
//! Such a tool sits in a frame on the site. Most of them build themselves with scripts and
//! load their data from their own address, so they only work when they run at that address.
//! The page checker's locked-down frame cannot give them that. So the tool is opened here,
//! by its own address, in a window nobody sees, the checker is run in it, and the result
//! is handed back.
//!
//! What keeps this safe and out of the way:
//! - The window is off the screen, cannot be given the keyboard, has no taskbar button and
//!   is not in the Alt+Tab list. Pop-up windows, downloads and message boxes are switched
//!   off, the window is muted, and every permission a page can ask for (location, clipboard,
//!   camera, many downloads) is refused without a question: the browser's own question box
//!   would show on the screen even though the window does not.
//! - It gets none of the app's commands: it shows a website, and every command needs a
//!   permission that only the app's own window has.
//! - It keeps nothing: a private browser profile, gone when the window closes. It has no
//!   cookies of the site being scanned and none of a saved sign-in.
//! - The answer comes back by asking the window for a value, not through a door the page
//!   could use. The tool's scripts run next to the checker and could change that answer,
//!   so the app treats it as a claim: it keeps only where each finding is, and uses its
//!   own words for what the finding means (see `trustedFindings` in crawler.ts).

use crate::App;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Every check gets a window name of its own: a closed window's name is not free at once.
const WINDOW: &str = "toolcheck";
static NEXT: AtomicU64 = AtomicU64::new(1);
/// The page gets this long to load, and the whole check this long.
const LOAD_TIMEOUT: Duration = Duration::from_secs(15);
const CHECK_TIMEOUT: Duration = Duration::from_secs(40);
/// The checker's answer is kept under this size (a tool is a small page).
const MAX_ANSWER: usize = 2 * 1024 * 1024;

/// Runs in every frame of the tool before its own scripts. No message boxes, no pop-ups,
/// no printing: a window nobody sees must not wait for a click. It also counts the tool's
/// own requests for data, so the checker can wait until the tool has what it asked for.
const QUIET: &str = r#"(function () {
  try {
    window.alert = function () {};
    window.confirm = function () { return false; };
    window.prompt = function () { return null; };
    window.print = function () {};
    window.open = function () { return null; };
    var busy = 0, last = Date.now();
    var start = function () { busy++; last = Date.now(); };
    var end = function () { busy--; last = Date.now(); };
    window.__sitescanNet = function () { return { busy: busy, last: last }; };
    var f = window.fetch;
    if (f) window.fetch = function () {
      start();
      var p;
      try { p = f.apply(this, arguments); } catch (e) { end(); throw e; }
      p.then(end, end);
      return p;
    };
    var send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      start();
      this.addEventListener('loadend', end);
      try { return send.apply(this, arguments); } catch (e) { end(); throw e; }
    };
  } catch (x) {}
})();"#;

/// Asks the window for the value of a piece of JavaScript. None = no answer in time.
pub(crate) async fn ask(win: &WebviewWindow, js: String, wait: Duration) -> Option<String> {
    let (tx, rx) = mpsc::channel::<String>();
    win.eval_with_callback(js, move |answer| {
        let _ = tx.send(answer);
    })
    .ok()?;
    // The answer arrives on the window's own thread; wait for it on a worker thread.
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(wait).ok()).await.ok().flatten()
}

/// No sound from a window nobody sees. Done in the browser itself, so a page cannot undo it.
fn mute(win: &WebviewWindow) {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
        use windows_core::Interface;
        let _ = win.with_webview(|w| unsafe {
            if let Ok(core) = w.controller().CoreWebView2() {
                if let Ok(newer) = core.cast::<ICoreWebView2_8>() {
                    let _ = newer.SetIsMuted(true);
                }
            }
        });
    }
    #[cfg(not(windows))]
    let _ = win;
}

/// Opens a tool by its own address in a hidden window, runs the page checker in it, and
/// returns `{"url": where the window ended up, "page": the checker's result}` as text.
/// `options` are the checker's options as JSON (made by the app's own window).
#[tauri::command]
pub async fn tool_check(app: AppHandle, url: String, width: f64, height: f64, options: String) -> Result<String, String> {
    let target = crate::signin::web(&url)?;
    if !crate::signin::may_show(&target) {
        return Err("That is not a web address.".into());
    }
    serde_json::from_str::<serde_json::Value>(&options).map_err(|_| "Bad options.".to_string())?;
    let engine = app
        .asset_resolver()
        .get("engine.js".into())
        .and_then(|a| String::from_utf8(a.bytes.to_vec()).ok())
        .ok_or("The page checker is missing.")?;
    let state = app.state::<App>();
    let _one_at_a_time = state.tool_lock.lock().await;
    close(&app);
    let label = format!("{WINDOW}-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut build = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(target))
        .title("Site Accessibility Scanner is checking a tool")
        .incognito(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .inner_size(width.clamp(240.0, 1600.0), height.clamp(200.0, 2000.0))
        .on_navigation(crate::signin::may_show)
        .on_download(|_, e| !matches!(e, DownloadEvent::Requested { .. }))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .initialization_script_for_all_frames(QUIET);
    // A window owned by the app's own window is not listed in Alt+Tab (Windows only).
    #[cfg(windows)]
    if let Some(main) = app.get_webview_window("main") {
        build = build.owner(&main).map_err(|e| e.to_string())?;
    }
    let win = build.build().map_err(|e| e.to_string())?;
    mute(&win);
    crate::show_quietly(&win);
    let out = check(&win, &engine, &options).await;
    let _ = win.destroy();
    out
}

/// Stops a check that is running (the person pressed Stop): its window is closed, and the
/// waiting `tool_check` gives up within a few seconds.
#[tauri::command]
pub fn tool_cancel(app: AppHandle) {
    close(&app);
}

/// Waits until the window shows a web page that has finished loading.
async fn loaded(win: &WebviewWindow, started: Instant) -> Result<(), String> {
    let mut silent = 0;
    loop {
        match ask(win, "location.protocol + '|' + document.readyState".into(), Duration::from_secs(3)).await {
            Some(state) if state.contains("http") && state.contains("complete") => return Ok(()),
            Some(_) => silent = 0,
            None => silent += 1,
        }
        // No answer three times: the window is gone (Stop was pressed) or the page is frozen.
        if silent >= 3 || started.elapsed() > LOAD_TIMEOUT {
            return Err("The tool did not load.".into());
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

async fn check(win: &WebviewWindow, engine: &str, options: &str) -> Result<String, String> {
    let started = Instant::now();
    // Puts the checker in. It waits until the tool has stopped building itself: no request
    // for data still open, and nothing new on the page or from the network for a moment
    // (twelve seconds at most). Then it runs and leaves its answer in one variable.
    let run = format!(
        r#"{engine}
;(function () {{
  window.__sitescanTool = null;
  var done = function (v) {{ try {{ window.__sitescanTool = JSON.stringify(v); }} catch (e) {{ window.__sitescanTool = JSON.stringify({{ error: 'unreadable result' }}); }} }};
  var go = function () {{
    var o = {options};
    o.pageUrl = location.href;
    window.SiteScanner.scanDocument(o).then(function (page) {{ done({{ url: location.href, page: page }}); }}, function (e) {{ done({{ error: String(e && e.message || e) }}); }});
  }};
  var began = Date.now(), changed = Date.now(), files = -1;
  var mo = new MutationObserver(function () {{ changed = Date.now(); }});
  mo.observe(document.documentElement, {{ childList: true, subtree: true, characterData: true, attributes: true }});
  var tick = setInterval(function () {{
    var n = performance.getEntriesByType('resource').length;
    if (n !== files) {{ files = n; changed = Date.now(); }}
    var net = window.__sitescanNet ? window.__sitescanNet() : {{ busy: 0, last: 0 }};
    var still = Date.now() - Math.max(changed, net.last);
    if ((net.busy <= 0 && still > 700) || Date.now() - began > 12000) {{ clearInterval(tick); mo.disconnect(); go(); }}
  }}, 150);
}})();
'started'"#
    );
    // If the tool loads a new page (a reload, a move to another address), the checker is
    // gone with the old one. It is put in once more; a second time the check gives up.
    let mut starts = 0;
    let mut silent = 0;
    loop {
        if started.elapsed() > CHECK_TIMEOUT {
            return Err("The check of the tool took too long.".into());
        }
        // The value comes back as JSON text: the answer itself, or "~" and what is there instead.
        let got = ask(win, "typeof window.__sitescanTool === 'string' ? window.__sitescanTool : '~' + typeof window.__sitescanTool".into(), Duration::from_secs(4)).await;
        match got.as_deref().map(serde_json::from_str::<String>) {
            Some(Ok(text)) if text == "~undefined" => {
                if starts >= 2 {
                    return Err("The tool kept loading new pages.".into());
                }
                loaded(win, started).await?;
                if ask(win, run.clone(), Duration::from_secs(10)).await.is_none() {
                    return Err("The checker could not be started in the tool.".into());
                }
                starts += 1;
                silent = 0;
            }
            Some(Ok(text)) if text.starts_with('~') => silent = 0,
            Some(Ok(text)) => {
                if text.len() > MAX_ANSWER {
                    return Err("The tool's result is too big.".into());
                }
                return Ok(text);
            }
            _ => {
                silent += 1;
                if silent >= 3 {
                    return Err("The tool stopped answering.".into());
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
    }
}

/// Closes every check window (Stop was pressed, or the app's own window is going away).
pub fn close(app: &AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(WINDOW) {
            let _ = w.destroy();
        }
    }
}
