//! Hand-off to an AI coding agent.
//!
//! Two ways in which a scan reaches an agent without a person in the middle:
//!
//! 1. After a scan: the fix plan and the report are written into a folder the owner picked
//!    for that site, and a command the owner typed is started there (for example a coding
//!    agent told to read the plan). Both are settings of the app, per site (`agent.json`).
//!
//! 2. MCP: started with `--mcp`, the app speaks the Model Context Protocol on its standard
//!    input and output. An agent can then list saved reports, read the problems of a page,
//!    and have one page checked again after it fixed it. The window is never shown.
//!
//! What keeps the command safe:
//! - Only the owner's own text is run, and it is read from the settings file here, never
//!   handed in by the page that asks for the run.
//! - Nothing that comes from a scanned website is put into the command. The site name, the
//!   score and the file paths go to the command as environment variables, and the site name
//!   is cut down to letters, digits, dots, dashes and a port.
//! - It runs without a window, in the folder the owner picked, and its output goes to a log.

use crate::{sched::OutFile, store, App};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

// ---------------- after a scan: folder and command ----------------

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentRule {
    /// The site this rule is for, as a host name ("www." does not matter).
    pub site: String,
    /// Where the fix plan and the report are written after each scan of that site.
    pub folder: String,
    /// A command started in that folder afterwards. Empty = none.
    pub command: String,
    /// Also after a scan a person started (not only after scheduled scans).
    pub manual: bool,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentSettings {
    pub rules: Vec<AgentRule>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    /// The program an agent starts for MCP (with `--mcp`).
    pub app_path: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HandOff {
    /// The folder the files were written to. Empty = no rule for this site.
    pub folder: String,
    /// The command was started.
    pub started: bool,
    /// Where the command's output goes.
    pub log: String,
    /// Why the command was not started, when the owner would expect it to.
    pub note: String,
}

/// "https://WWW.Example.com:8080/shop" -> "example.com:8080". Only letters, digits, dots,
/// dashes and a port are kept: the result is used in a file name and as a variable's value.
pub fn site_key(s: &str) -> String {
    let s = s.trim().to_lowercase();
    let s = s.split("://").last().unwrap_or("");
    let s = s.split(['/', '?', '#']).next().unwrap_or("");
    let s = s.rsplit('@').next().unwrap_or("");
    let s = s.strip_prefix("www.").unwrap_or(s);
    s.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':')).take(120).collect()
}

fn load(app: &App) -> AgentSettings {
    app.store.read("agent.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn agent_settings_load(app: State<'_, App>) -> AgentSettings {
    load(&app)
}

#[tauri::command]
pub fn agent_settings_save(app: State<'_, App>, settings: AgentSettings) -> Result<(), String> {
    let mut seen = Vec::new();
    for r in &settings.rules {
        let key = site_key(&r.site);
        if key.is_empty() {
            return Err("Type the website this is for, for example www.your-business.com".into());
        }
        if seen.contains(&key) {
            return Err(format!("{key} is in the list twice. Keep one."));
        }
        seen.push(key);
        if r.folder.trim().is_empty() {
            return Err(format!("Pick a folder for {}.", r.site));
        }
        if !PathBuf::from(r.folder.trim()).is_dir() {
            return Err(format!("This folder does not exist: {}", r.folder));
        }
        if r.command.contains(['\n', '\r']) {
            return Err("The command must be one line.".into());
        }
    }
    app.store.write("agent.json", &serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?)
}

#[tauri::command]
pub fn agent_info() -> AgentInfo {
    AgentInfo { app_path: crate::sched::app_path().unwrap_or_default() }
}

/// Lets the owner pick the folder with the system's own folder box.
#[tauri::command]
pub async fn agent_pick_folder(window: tauri::Window) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(&window).pick_folder(move |f| {
        let _ = tx.send(f);
    });
    rx.await.ok().flatten().and_then(|f| f.into_path().ok()).map(|p| p.display().to_string())
}

fn start_command(command: &str, folder: &PathBuf, env: &[(&str, String)], log: &PathBuf) -> Result<u32, String> {
    // Windows: a scheduled run may sit in a job of the Task Scheduler, which can end every
    // program in it when the app closes. Ask to leave the job; where that is not allowed, start anyway.
    #[cfg(windows)]
    {
        if let Ok(pid) = start_command_with(command, folder, env, log, 0x0100_0000) {
            return Ok(pid);
        }
    }
    start_command_with(command, folder, env, log, 0)
}

fn start_command_with(command: &str, folder: &PathBuf, env: &[(&str, String)], log: &PathBuf, _more_flags: u32) -> Result<u32, String> {
    if let Some(dir) = log.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let out = std::fs::File::create(log).map_err(|e| e.to_string())?;
    let err = out.try_clone().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd");
        // /S with one pair of quotes around everything: cmd runs the text between them as typed.
        c.raw_arg(format!("/D /S /C \"{command}\""));
        // No console window; its own group, so it lives on when the app closes.
        c.creation_flags(0x0800_0000 | 0x0000_0200 | _more_flags);
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = Command::new("sh");
        c.arg("-c").arg(command);
        c
    };
    c.current_dir(folder).stdin(Stdio::null()).stdout(out).stderr(err);
    for (k, v) in env {
        if !v.is_empty() {
            c.env(k, v);
        }
    }
    c.spawn().map(|child| child.id()).map_err(|e| format!("The command could not be started: {e}"))
}

/// The only files a hand-off writes. The folder is the owner's project: a page must never be
/// able to put a file of another name there (an agent's own instruction file, a config).
pub const FILES: [&str; 4] = ["ACCESSIBILITY-FIXES.md", "ACCESSIBILITY-FIXES-ALL.json", "accessibility-report.json", "accessibility-summary.txt"];

/// After a scan: writes the files into the folder picked for this site and starts the
/// owner's command there. `site` is the scanned site's host name. `checked` = at least one
/// page was checked (a scan that saw nothing starts no agent). Whether this run is a
/// scheduled one is known here (the app was started with --scan), not taken from the page.
#[tauri::command(async)]
pub fn agent_hand_off(app: State<'_, App>, site: String, checked: bool, score: i32, files: Vec<OutFile>) -> Result<HandOff, String> {
    let scheduled = crate::sched::launch_job_from_args().is_some();
    if let Some(f) = files.iter().find(|f| !FILES.contains(&f.name.as_str())) {
        return Err(format!("Not a hand-off file: {}", f.name));
    }
    let key = site_key(&site);
    let Some(rule) = load(&app).rules.into_iter().find(|r| !key.is_empty() && site_key(&r.site) == key) else {
        return Ok(HandOff::default());
    };
    let folder = PathBuf::from(rule.folder.trim());
    if !folder.is_dir() {
        return Err(format!("The folder for {key} does not exist any more: {}", rule.folder));
    }
    let mut fix = String::new();
    let mut report = String::new();
    for f in &files {
        let path = folder.join(&f.name);
        store::write_atomic(&path, &f.content)?;
        if f.name == FILES[0] {
            fix = path.display().to_string();
        }
        if f.name == FILES[2] {
            report = path.display().to_string();
        }
    }
    let mut out = HandOff { folder: folder.display().to_string(), ..Default::default() };
    let command = rule.command.trim();
    if command.is_empty() {
        return Ok(out);
    }
    if !scheduled && !rule.manual {
        return Ok(out);
    }
    if !checked {
        out.note = "No page could be checked, so the command was not started.".into();
        return Ok(out);
    }
    let log = app.store.root.join("agent").join(format!("{}.log", key.replace(':', "-")));
    let env = [
        ("SITESCAN_SITE", key.clone()),
        ("SITESCAN_FOLDER", out.folder.clone()),
        ("SITESCAN_FIX_FILE", fix),
        ("SITESCAN_REPORT_FILE", report),
        ("SITESCAN_SCORE", score.to_string()),
    ];
    start_command(command, &folder, &env, &log)?;
    out.started = true;
    out.log = log.display().to_string();
    Ok(out)
}

// ---------------- MCP ----------------

/// The app was started for an agent: no window is shown, and tool calls come in on standard input.
pub fn mcp_mode() -> bool {
    std::env::args().any(|a| a == "--mcp")
}

pub struct Mcp {
    pub on: bool,
    next_id: AtomicU64,
    /// Calls waiting for the app's page to pick them up.
    calls_tx: tokio::sync::mpsc::UnboundedSender<Value>,
    calls_rx: tokio::sync::Mutex<tokio::sync::mpsc::UnboundedReceiver<Value>>,
    /// Calls the page is working on: where their answer goes.
    waiting: Mutex<HashMap<u64, mpsc::Sender<McpReply>>>,
    /// The call handed to the page and not answered yet. Handed out again when the page asks
    /// afresh (it loaded again and lost the call).
    current: Mutex<Option<Value>>,
    out: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpReply {
    pub id: u64,
    pub text: String,
    #[serde(default)]
    pub is_error: bool,
}

impl Mcp {
    pub fn new() -> Self {
        let (calls_tx, rx) = tokio::sync::mpsc::unbounded_channel();
        Mcp { on: mcp_mode(), next_id: AtomicU64::new(1), calls_tx, calls_rx: tokio::sync::Mutex::new(rx), waiting: Mutex::new(HashMap::new()), current: Mutex::new(None), out: Mutex::new(()) }
    }

    fn send(&self, msg: &Value) {
        let _one = self.out.lock().unwrap_or_else(|e| e.into_inner());
        let mut o = std::io::stdout().lock();
        let _ = writeln!(o, "{msg}");
        let _ = o.flush();
    }
}

/// The app's page asks for the next tool call, and hands in the answer to the one before.
/// Returns nothing at once when the app was not started for an agent.
#[tauri::command]
pub async fn mcp_next(app: State<'_, App>, reply: Option<McpReply>) -> Result<Option<Value>, String> {
    if !app.mcp.on {
        return Ok(None);
    }
    let fresh = reply.is_none();
    if let Some(r) = reply {
        let to = app.mcp.waiting.lock().unwrap_or_else(|e| e.into_inner()).remove(&r.id);
        if let Some(to) = to {
            let _ = to.send(r);
        }
        *app.mcp.current.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    let mut rx = app.mcp.calls_rx.lock().await;
    if fresh {
        // The page has no call in hand. One that was handed out and is still waiting for its
        // answer was lost (the page loaded again): hand it out once more.
        let lost = app.mcp.current.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(call) = lost {
            let still = call["id"].as_u64().is_some_and(|id| app.mcp.waiting.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&id));
            if still {
                return Ok(Some(call));
            }
        }
    }
    // Give up the wait now and then, so a page that loaded again is not locked out by the
    // question its old self left behind. The page asks again at once.
    match tokio::time::timeout(Duration::from_secs(25), rx.recv()).await {
        Ok(Some(call)) => {
            *app.mcp.current.lock().unwrap_or_else(|e| e.into_inner()) = Some(call.clone());
            Ok(Some(call))
        }
        Ok(None) => Ok(None),
        Err(_) => Ok(Some(json!({ "idle": true }))),
    }
}

/// A page check with four screen sizes and a keyboard test can take a few minutes.
const CALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

fn tools() -> Value {
    let site = json!({ "type": "string", "description": "The website, as a host name or any address on it (\"www.example.com\"). Leave out when there is only one site." });
    let report_id = json!({ "type": "string", "description": "The id of a saved report (from list_reports). Leave out for the newest report of the site." });
    json!([
        {
            "name": "list_reports",
            "description": "Lists the scan reports saved in Site Accessibility Scanner on this computer, newest first: id, site, date, score (0-100), pages checked and number of problem types.",
            "inputSchema": { "type": "object", "properties": { "site": site } }
        },
        {
            "name": "get_fix_plan",
            "description": "The fix plan of a saved report, written for a coding agent: every problem with why it matters, how to fix it and example places, plus the rules to work by. Read this first. Long: can be 50,000 characters.",
            "inputSchema": { "type": "object", "properties": { "site": site, "report_id": report_id } }
        },
        {
            "name": "list_pages",
            "description": "The pages of a saved report with the number of problems on each, worst first.",
            "inputSchema": { "type": "object", "properties": { "site": site, "report_id": report_id, "limit": { "type": "integer", "description": "Most pages to list. Default 50." } } }
        },
        {
            "name": "get_page_problems",
            "description": "The problems a saved report found on one page: for each, what it is, the standard it breaks, how to fix it and the elements (CSS selector and HTML).",
            "inputSchema": { "type": "object", "properties": { "url": { "type": "string", "description": "The page's address as in the report." }, "report_id": report_id }, "required": ["url"] }
        },
        {
            "name": "check_page",
            "description": "Checks ONE page again now, with the real checker (four screen sizes, keyboard test), and says which problems are gone, which are still there and which are new, compared with the saved report. Use it after you fixed a page. It reads the address you give, so the fix must be visible there: when you work on a copy (staging or localhost), give that address in url and the live page it stands for in compare_to. Takes about a minute. Findings marked 'a person must check' cannot be confirmed by a tool. Site-wide findings (broken links elsewhere, the sitemap) need a full scan in the app.",
            "inputSchema": { "type": "object", "properties": {
                "url": { "type": "string", "description": "The address to read now. May be a staging or localhost address." },
                "compare_to": { "type": "string", "description": "The address of the same page in the saved report, when it differs from url." },
                "report_id": report_id
            }, "required": ["url"] }
        }
    ])
}

fn handle(app: &AppHandle, line: &str) {
    let state = app.state::<App>();
    let mcp = &state.mcp;
    let Ok(msg) = serde_json::from_str::<Value>(line) else {
        mcp.send(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }));
        return;
    };
    let id = msg.get("id").filter(|v| !v.is_null()).cloned();
    // A notification (no id) gets no answer. Neither does an answer to something we never asked.
    let (Some(id), Some(method)) = (id, msg.get("method").and_then(|m| m.as_str())) else { return };
    let ok = |result: Value| json!({ "jsonrpc": "2.0", "id": id, "result": result });
    match method {
        "initialize" => {
            let asked = msg.pointer("/params/protocolVersion").and_then(|v| v.as_str()).unwrap_or("2025-06-18");
            let version = if ["2024-11-05", "2025-03-26", "2025-06-18"].contains(&asked) { asked } else { "2025-06-18" };
            mcp.send(&ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "site-accessibility-scanner", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "Site Accessibility Scanner: reports of website scans for accessibility (WCAG / ADA) and general web problems, saved on this computer. Start with list_reports and get_fix_plan. Fix on a copy of the site, never the live site. After a fix, call check_page on the copy's address to see that the problem is gone. A scan can be wrong: check a finding on the real page before you change code."
            })));
        }
        "ping" => mcp.send(&ok(json!({}))),
        "tools/list" => mcp.send(&ok(json!({ "tools": tools() }))),
        "tools/call" => {
            let name = msg.pointer("/params/name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let args = msg.pointer("/params/arguments").cloned().unwrap_or_else(|| json!({}));
            if !tools().as_array().is_some_and(|t| t.iter().any(|x| x["name"] == name.as_str())) {
                mcp.send(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": format!("Unknown tool: {name}") } }));
                return;
            }
            let n = mcp.next_id.fetch_add(1, Ordering::Relaxed);
            let (tx, rx) = mpsc::channel();
            mcp.waiting.lock().unwrap_or_else(|e| e.into_inner()).insert(n, tx);
            let _ = mcp.calls_tx.send(json!({ "id": n, "name": name, "args": args }));
            // Wait on a thread of its own, so a ping is still answered during a long check.
            let app = app.clone();
            std::thread::spawn(move || {
                let state = app.state::<App>();
                let (text, is_error) = match rx.recv_timeout(CALL_TIMEOUT) {
                    Ok(r) => (r.text, r.is_error),
                    Err(_) => {
                        state.mcp.waiting.lock().unwrap_or_else(|e| e.into_inner()).remove(&n);
                        ("The app did not answer in time.".to_string(), true)
                    }
                };
                state.mcp.send(&json!({ "jsonrpc": "2.0", "id": id, "result": { "content": [{ "type": "text", "text": text }], "isError": is_error } }));
            });
        }
        _ => mcp.send(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Method not found: {method}") } })),
    }
}

/// Reads the agent's messages, one JSON object per line, until it closes the pipe. Then the app ends.
pub fn serve(app: AppHandle) {
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            let line = line.trim();
            if !line.is_empty() {
                handle(&app, line);
            }
        }
        app.exit(0);
    });
}
