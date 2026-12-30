// Site Accessibility Scanner desktop app.
// Rust does the long-running work (downloading pages, checking links, saving
// reports and resume points, scheduling, email); the window shows the screens
// and runs the page checks in a locked-down frame.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod claude_link;
mod net;
mod agent;
mod sched;
mod signin;
mod store;
mod tool;

use sched::{Awake, EmailSettings, LaunchJob, NewSchedule, OutFile, ScheduleRow};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

struct App {
    net: net::Net,
    store: store::Store,
    awake: Mutex<Awake>,
    launch: Mutex<Option<LaunchJob>>,
    /// The site name typed when the sign-in window was opened.
    signin_for: Mutex<Option<String>>,
    /// One piece of sign-in work at a time (they share one hidden window).
    signin_lock: tokio::sync::Mutex<()>,
    /// One tool of another company is checked at a time (they share one hidden window).
    tool_lock: tokio::sync::Mutex<()>,
    /// The addresses whose pages the browser engine downloads, while a scan runs (browser.rs).
    browser: tokio::sync::Mutex<Vec<browser::Site>>,
    /// Tool calls of an AI agent, when the app was started with --mcp (agent.rs).
    mcp: agent::Mcp,
}

// ---------------- scanning ----------------

#[tauri::command]
async fn fetch_page(handle: tauri::AppHandle, app: State<'_, App>, url: String) -> Result<net::FetchResult, String> {
    if let Some(page) = browser::page(&handle, &app.net, &url).await {
        return Ok(page);
    }
    Ok(app.net.fetch_page(&url).await)
}

#[tauri::command]
async fn fetch_text(handle: tauri::AppHandle, app: State<'_, App>, url: String, spare: Option<bool>) -> Result<Option<String>, String> {
    if let Some(text) = browser::text(&handle, &app.net, &url, spare.unwrap_or(false)).await {
        return Ok(text);
    }
    Ok(app.net.fetch_text(&url, spare.unwrap_or(false)).await)
}

/// A linked file's bytes (a PDF), handed to JavaScript as an ArrayBuffer. Empty = nothing.
#[tauri::command]
async fn fetch_bytes(app: State<'_, App>, url: String) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(app.net.fetch_bytes(&url).await.unwrap_or_default()))
}

#[tauri::command]
async fn check_links(handle: tauri::AppHandle, app: State<'_, App>, urls: Vec<String>, concurrency: Option<usize>) -> Result<Vec<net::LinkStatus>, String> {
    Ok(browser::links(&handle, &app.net, urls, concurrency.unwrap_or(8)).await)
}

/// Speed limit for downloads and link checks, in requests per second.
#[tauri::command]
async fn set_speed(app: State<'_, App>, per_second: f64) -> Result<(), String> {
    app.net.set_speed(per_second).await;
    Ok(())
}

/// [current gap, chosen gap] in milliseconds; larger current = the site pushed back.
#[tauri::command]
async fn speed_status(app: State<'_, App>) -> Result<(u64, u64), String> {
    Ok(app.net.current_gap_ms().await)
}

#[tauri::command]
fn keep_awake(app: State<'_, App>, on: bool) {
    app.awake.lock().unwrap().set(on);
}

// ---------------- reports and resume point ----------------

#[tauri::command]
fn report_index(app: State<'_, App>) -> String {
    app.store.report_index()
}

#[tauri::command]
fn report_save(app: State<'_, App>, id: String, json: String, index: String) -> Result<u64, String> {
    app.store.report_save(&id, &json, &index)
}

#[tauri::command]
fn report_load(app: State<'_, App>, id: String) -> Result<Option<String>, String> {
    app.store.report_load(&id)
}

#[tauri::command]
fn report_delete(app: State<'_, App>, id: String, index: String) -> Result<(), String> {
    app.store.report_delete(&id, &index)
}

#[tauri::command]
fn checkpoint_save(app: State<'_, App>, json: String) -> Result<(), String> {
    app.store.checkpoint_save(&json)
}

#[tauri::command]
fn checkpoint_load(app: State<'_, App>) -> Option<String> {
    app.store.checkpoint_load()
}

#[tauri::command]
fn checkpoint_clear(app: State<'_, App>) {
    app.store.checkpoint_clear()
}

#[tauri::command]
fn data_folder(app: State<'_, App>) -> String {
    app.store.root.display().to_string()
}

#[tauri::command]
fn open_folder(app: State<'_, App>, sub: Option<String>) -> Result<(), String> {
    let mut p = app.store.root.clone();
    if let Some(s) = sub.filter(|s| s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')) {
        p = p.join(s);
    }
    std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    let opener = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener).arg(&p).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Opens a web address in the computer's own browser. Only http and https,
/// and never anything a shell could read as more than one argument.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://"))
        || url.len() > 2000
        || url.chars().any(|c| c.is_control() || c.is_whitespace() || c == '"')
    {
        return Err("Not a web address.".into());
    }
    // Windows: not "explorer <address>". Explorer opens a folder window instead of the
    // browser when the address has a "?" part with "&" in it (the "Report a problem" link).
    let mut open = if cfg!(windows) {
        let mut c = std::process::Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else {
        std::process::Command::new("xdg-open")
    };
    open.arg(&url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// "Save as" box, then writes the file. Returns the chosen path, or None if cancelled.
#[tauri::command]
async fn save_text_as(window: tauri::Window, name: String, content: String) -> Result<Option<String>, String> {
    let ext = name.rsplit('.').next().unwrap_or("txt").to_string();
    let picked = window
        .dialog()
        .file()
        .set_file_name(&name)
        .add_filter(ext.to_uppercase(), &[ext.as_str()])
        .blocking_save_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

/// "Choose a folder" box, then writes the files into it. Returns the folder, or None if cancelled.
#[tauri::command]
async fn save_files_to_folder(window: tauri::Window, files: Vec<sched::OutFile>) -> Result<Option<String>, String> {
    let picked = window.dialog().file().set_title("Choose your website's project folder").blocking_pick_folder();
    let Some(dir) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    for f in &files {
        let name: String = f.name.chars().filter(|c| !matches!(c, '/' | '\\' | ':')).collect();
        if name.is_empty() || name.starts_with('.') {
            return Err("Bad file name.".into());
        }
        std::fs::write(dir.join(name), &f.content).map_err(|e| e.to_string())?;
    }
    Ok(Some(dir.display().to_string()))
}

/// "Open" box for a saved report file.
#[tauri::command]
async fn open_text_file(window: tauri::Window) -> Result<Option<String>, String> {
    let picked = window.dialog().file().add_filter("Report", &["json"]).blocking_pick_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

// ---------------- notifications and schedules ----------------

#[tauri::command]
fn email_settings_load(app: State<'_, App>) -> EmailSettings {
    app.store.read("email.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

#[tauri::command]
fn email_settings_save(app: State<'_, App>, settings: EmailSettings) -> Result<(), String> {
    app.store.write("email.json", &serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?)
}

#[tauri::command]
async fn email_send(settings: EmailSettings, subject: String, html: String, text: String, files: Vec<OutFile>) -> Result<(), String> {
    sched::send_email(&settings, &subject, &html, &text, &files).await
}

#[tauri::command]
async fn webhook_send(url: String, text: String) -> Result<(), String> {
    sched::post_webhook(&url, &text).await
}

#[tauri::command]
fn schedule_create(s: NewSchedule) -> Result<String, String> {
    sched::schedule_create(s)
}

#[tauri::command]
fn schedule_list() -> Result<Vec<ScheduleRow>, String> {
    sched::schedule_list()
}

#[tauri::command]
fn schedule_delete(name: String) -> Result<(), String> {
    sched::schedule_delete(&name)
}

#[tauri::command]
fn schedule_run_now(name: String) -> Result<(), String> {
    sched::schedule_run_now(&name)
}

/// The job a scheduled run was started with (only handed out once).
#[tauri::command]
fn launch_job(app: State<'_, App>) -> Option<LaunchJob> {
    app.launch.lock().unwrap().take()
}

/// Writes a scheduled scan's files into its output folder. Returns the folder.
#[tauri::command]
fn write_outputs(app: State<'_, App>, folder: Option<String>, site: String, files: Vec<OutFile>) -> Result<String, String> {
    let site: String = site.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '-' }).collect();
    let dir = folder.map(PathBuf::from).unwrap_or_else(|| app.store.root.join("scheduled").join(site));
    for f in &files {
        let name: String = f.name.chars().filter(|c| !matches!(c, '/' | '\\' | ':')).collect();
        store::write_atomic(&dir.join(name), &f.content)?;
    }
    Ok(dir.display().to_string())
}

/// Adds a line to app.log in the data folder (scheduled runs have nobody watching).
#[tauri::command]
fn log_line(app: State<'_, App>, text: String) {
    use std::io::Write;
    let path = app.store.root.join("app.log");
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 2_000_000 {
            let _ = std::fs::rename(&path, app.store.root.join("app.old.log"));
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "{secs} {}", text.replace(['\n', '\r'], " "));
    }
}

#[tauri::command]
fn quit(app_handle: tauri::AppHandle) {
    app_handle.exit(0);
}

/// Desktop tests set SITESCAN_TEST_WINDOWS=offscreen. The app's windows then open far off
/// the screen and never come to the front, so a test run does not take the screen or the
/// keyboard away from the person working at the computer.
pub fn quiet_windows() -> bool {
    // Started for an AI agent (--mcp): the app works for the agent and shows nothing.
    std::env::var("SITESCAN_TEST_WINDOWS").is_ok_and(|v| v == "offscreen") || agent::mcp_mode()
}

/// Shows a window in a quiet test run: well outside every screen, and without bringing it
/// to the front. The window is made hidden first; one system call then moves and shows it.
/// (The usual "show" would bring it to the front, and a place outside the screen that is
/// asked for when the window is made is not honoured.)
pub fn show_quietly(win: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW};
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                SetWindowPos(hwnd.0 as _, std::ptr::null_mut(), -30000, -30000, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = win.set_position(tauri::PhysicalPosition::new(-30000, -30000));
        let _ = win.show();
    }
}

/// Hides a window for sure. A window shown by show_quietly was shown behind the back of
/// the window library, which then thinks it is still hidden and does nothing when asked to hide it.
pub fn hide_for_sure(win: &tauri::WebviewWindow) {
    let _ = win.hide();
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                ShowWindow(hwnd.0 as _, SW_HIDE);
            }
        }
    }
}

fn main() {
    let mut context = tauri::generate_context!();
    if quiet_windows() {
        for w in &mut context.config_mut().app.windows {
            w.focus = false;
            w.visible = false;
            w.skip_taskbar = true;
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // SITESCAN_DATA_DIR lets tests use their own folder instead of the real reports.
            let root = std::env::var_os("SITESCAN_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("SiteAccessibilityScanner")));
            app.manage(App {
                net: net::Net::new(),
                store: store::Store::new(root),
                awake: Mutex::new(Awake::new()),
                launch: Mutex::new(sched::launch_job_from_args()),
                signin_for: Mutex::new(None),
                signin_lock: tokio::sync::Mutex::new(()),
                tool_lock: tokio::sync::Mutex::new(()),
                browser: tokio::sync::Mutex::new(Vec::new()),
                mcp: agent::Mcp::new(),
            });
            if agent::mcp_mode() {
                agent::serve(app.handle().clone());
            }
            if quiet_windows() {
                if let Some(main) = app.get_webview_window("main") {
                    show_quietly(&main);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the app's own window also closes a sign-in window that is still open.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed) {
                signin::close_all(window.app_handle());
                tool::close(window.app_handle());
                browser::close(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            fetch_page,
            check_links,
            fetch_text,
            fetch_bytes,
            set_speed,
            speed_status,
            keep_awake,
            report_index,
            report_save,
            report_load,
            report_delete,
            checkpoint_save,
            checkpoint_load,
            checkpoint_clear,
            data_folder,
            open_folder,
            open_url,
            save_text_as,
            open_text_file,
            save_files_to_folder,
            email_settings_load,
            email_settings_save,
            email_send,
            webhook_send,
            schedule_create,
            schedule_list,
            schedule_delete,
            schedule_run_now,
            launch_job,
            write_outputs,
            log_line,
            quit,
            signin::signin_open,
            signin::signin_done,
            signin::signin_cancel,
            signin::signin_list,
            signin::signin_forget,
            signin::signin_use,
            signin::signin_shown,
            tool::tool_check,
            tool::tool_cancel,
            browser::browser_site,
            browser::browser_person_open,
            browser::browser_person_done,
            agent::agent_settings_load,
            agent::agent_settings_save,
            agent::agent_info,
            agent::agent_pick_folder,
            agent::agent_hand_off,
            claude_link::claude_open,
            claude_link::claude_info,
            agent::mcp_next
        ])
        .run(context)
        .expect("error while running Site Accessibility Scanner");
}
