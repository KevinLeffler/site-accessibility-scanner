//! Checks another company's tool (a booking form, a chat box) in a real browser window.
//!
//! Such a tool sits in a frame on the site. Most of them build themselves with scripts and
//! load their data from their own address, so they only work when they run at that address.
//! The page checker's locked-down frame cannot give them that. So the tool is opened here,
//! by its own address, in a window nobody sees, the checker is run in it, and the result
//! is handed back.
//!
//! What keeps this safe and out of the way:
//! - The window is off the screen, never comes to the front and has no taskbar button.
//!   Pop-up windows, downloads, message boxes and sound are switched off.
//! - It gets none of the app's commands: it shows a website, and every command needs a
//!   permission that only the app's own window has.
//! - It keeps nothing: a private browser profile, gone when the window closes. It has no
//!   cookies of the site being scanned and none of a saved sign-in.
//! - The answer comes back by asking the window for a value, not through a door the page
//!   could use. A tool can only lie about itself, and what it says is treated as text.

use crate::App;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const WINDOW: &str = "toolcheck";
/// The page gets this long to load, and the whole check this long.
const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
const CHECK_TIMEOUT: Duration = Duration::from_secs(50);
/// The checker's answer is kept under this size (a tool is a small page).
const MAX_ANSWER: usize = 4 * 1024 * 1024;

/// Runs in every frame of the tool before its own scripts: no message boxes, no pop-ups,
/// no printing, no sound. A window nobody sees must not talk or wait for a click.
const QUIET: &str = r#"(function () {
  try {
    window.alert = function () {};
    window.confirm = function () { return false; };
    window.prompt = function () { return null; };
    window.print = function () {};
    window.open = function () { return null; };
    var hush = function (e) { try { e.target.muted = true; } catch (x) {} };
    document.addEventListener('play', hush, true);
    document.addEventListener('loadstart', hush, true);
    var play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { try { this.muted = true; } catch (x) {} return play.apply(this, arguments); };
    if (window.AudioNode && window.AudioDestinationNode) {
      var connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (to) { return to instanceof AudioDestinationNode ? to : connect.apply(this, arguments); };
    }
    if (window.speechSynthesis) window.speechSynthesis.speak = function () {};
  } catch (x) {}
})();"#;

/// Asks the window for the value of a piece of JavaScript. None = no answer in time.
async fn ask(win: &WebviewWindow, js: String, wait: Duration) -> Option<String> {
    let (tx, rx) = mpsc::channel::<String>();
    win.eval_with_callback(js, move |answer| {
        let _ = tx.send(answer);
    })
    .ok()?;
    // The answer arrives on the window's own thread; wait for it on a worker thread.
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(wait).ok()).await.ok().flatten()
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
    if let Some(old) = app.get_webview_window(WINDOW) {
        let _ = old.destroy();
    }
    let win = WebviewWindowBuilder::new(&app, WINDOW, WebviewUrl::External(target))
        .title("Site Accessibility Scanner is checking a tool")
        .incognito(true)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .decorations(false)
        .inner_size(width.clamp(240.0, 1600.0), height.clamp(200.0, 2000.0))
        .on_navigation(crate::signin::may_show)
        .on_download(|_, e| !matches!(e, DownloadEvent::Requested { .. }))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .initialization_script_for_all_frames(QUIET)
        .build()
        .map_err(|e| e.to_string())?;
    crate::show_quietly(&win);
    let out = check(&win, &engine, &options).await;
    let _ = win.destroy();
    out
}

async fn check(win: &WebviewWindow, engine: &str, options: &str) -> Result<String, String> {
    let started = Instant::now();
    // Wait until the tool's own page is there and has finished loading.
    loop {
        let state = ask(win, "location.protocol + '|' + document.readyState".into(), Duration::from_secs(3)).await.unwrap_or_default();
        if state.contains("http") && state.contains("complete") {
            break;
        }
        if started.elapsed() > LOAD_TIMEOUT {
            return Err("The tool did not load.".into());
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    // Put the checker in. It waits until the tool has stopped building itself (half a second
    // of quiet, eight seconds at most), runs, and leaves its answer in one variable.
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
  var t, end = setTimeout(function () {{ mo.disconnect(); go(); }}, 8000);
  var mo = new MutationObserver(function () {{ clearTimeout(t); t = setTimeout(fin, 500); }});
  var fin = function () {{ mo.disconnect(); clearTimeout(end); go(); }};
  mo.observe(document.documentElement, {{ childList: true, subtree: true, characterData: true }});
  t = setTimeout(fin, 500);
}})();
'started'"#
    );
    if ask(win, run, Duration::from_secs(10)).await.is_none() {
        return Err("The checker could not be started in the tool.".into());
    }
    loop {
        tokio::time::sleep(Duration::from_millis(400)).await;
        // The value comes back as JSON text of a JSON text (or of null).
        let got = ask(win, "window.__sitescanTool".into(), Duration::from_secs(5)).await;
        if let Some(Ok(Some(text))) = got.map(|g| serde_json::from_str::<Option<String>>(&g)) {
            if text.len() > MAX_ANSWER {
                return Err("The tool's result is too big.".into());
            }
            return Ok(text);
        }
        if started.elapsed() > CHECK_TIMEOUT {
            return Err("The check of the tool took too long.".into());
        }
    }
}

/// The app's own window is going away: the check window must not stay behind.
pub fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(WINDOW) {
        let _ = w.destroy();
    }
}
