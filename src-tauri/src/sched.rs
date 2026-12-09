//! Scheduled scans (Windows Task Scheduler), the start-up job a scheduled
//! run passes on the command line, report emails, and keeping the PC awake.

use lettre::message::header::ContentType;
use lettre::message::{Attachment, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use serde::{Deserialize, Serialize};
use std::process::Command;
use std::sync::mpsc;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const TASK_FOLDER: &str = "SiteAccessibilityScanner";

// ---------------- start-up job ----------------

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LaunchJob {
    pub url: String,
    pub pages: u32,
    pub level: String,
    pub scope: String,
    pub email: bool,
    pub out: Option<String>,
}

/// Reads `--scan <url> [--pages N (0 = no limit)] [--level AA] [--scope site] [--email] [--out DIR]`.
pub fn launch_job_from_args() -> Option<LaunchJob> {
    let args: Vec<String> = std::env::args().collect();
    let mut job = LaunchJob { pages: 0, level: "AA".into(), scope: "site".into(), ..Default::default() };
    let mut i = 1;
    let mut found = false;
    while i < args.len() {
        let next = args.get(i + 1).cloned().unwrap_or_default();
        match args[i].as_str() {
            "--scan" => { job.url = next; found = true; i += 1; }
            "--pages" => { job.pages = next.parse().unwrap_or(0); i += 1; }
            "--level" => { job.level = next.to_uppercase(); i += 1; }
            "--scope" => { job.scope = next; i += 1; }
            "--out" => { job.out = Some(next); i += 1; }
            "--email" => job.email = true,
            _ => {}
        }
        i += 1;
    }
    (found && !job.url.is_empty()).then_some(job)
}

// ---------------- Task Scheduler ----------------

fn schtasks(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("schtasks");
    cmd.args(args);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().map_err(|e| format!("could not run Task Scheduler: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        Ok(text)
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { text.trim().to_string() } else { err })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSchedule {
    pub name: String,
    pub freq: String, // daily | weekly | monthly
    pub day: String,  // MON..SUN for weekly
    pub date: u32,    // 1..28 for monthly
    pub time: String, // HH:MM
    pub url: String,
    pub pages: u32,
    pub level: String,
    pub scope: String,
    pub email: bool,
}

fn clean_name(s: &str) -> String {
    let n: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ' ' { c } else { '-' }).collect();
    n.trim().chars().take(60).collect()
}

pub fn schedule_create(s: NewSchedule) -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    if s.url.contains('"') || !(s.url.starts_with("http://") || s.url.starts_with("https://")) {
        return Err("The website address must start with http:// or https://".into());
    }
    if !["daily", "weekly", "monthly"].contains(&s.freq.as_str()) {
        return Err("Pick daily, weekly or monthly".into());
    }
    let level = match s.level.as_str() { "A" | "AA" | "AAA" => s.level.as_str(), _ => "AA" };
    let scope = match s.scope.as_str() { "site" | "folder" | "page" | "links" => s.scope.as_str(), _ => "site" };
    let mut run = format!("\"{}\" --scan \"{}\" --pages {} --level {} --scope {}", exe.display(), s.url, s.pages.min(1_000_000), level, scope);
    if s.email {
        run.push_str(" --email");
    }
    if run.len() > 260 {
        return Err("The website address is too long for Task Scheduler (shorten it).".into());
    }
    let task = format!("{TASK_FOLDER}\\{}", clean_name(&s.name));
    let mut args: Vec<String> = vec!["/Create".into(), "/F".into(), "/TN".into(), task.clone(), "/TR".into(), run, "/ST".into(), s.time.clone()];
    match s.freq.as_str() {
        "daily" => args.extend(["/SC".into(), "DAILY".into()]),
        "weekly" => args.extend(["/SC".into(), "WEEKLY".into(), "/D".into(), s.day.to_uppercase()]),
        _ => args.extend(["/SC".into(), "MONTHLY".into(), "/D".into(), s.date.clamp(1, 28).to_string()]),
    }
    let refs: Vec<&str> = args.iter().map(|a| a.as_str()).collect();
    schtasks(&refs)?;
    Ok(task)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRow {
    pub name: String,
    pub next_run: String,
    pub last_run: String,
    pub status: String,
    pub command: String,
    pub schedule: String,
}

fn split_csv(line: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => { cur.push('"'); chars.next(); }
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

pub fn schedule_list() -> Result<Vec<ScheduleRow>, String> {
    let text = match schtasks(&["/Query", "/FO", "CSV", "/V", "/TN", &format!("\\{TASK_FOLDER}\\")]) {
        Ok(t) => t,
        Err(_) => return Ok(vec![]), // folder does not exist yet
    };
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let header = match lines.next() { Some(h) => split_csv(h), None => return Ok(vec![]) };
    let col = |name: &str| header.iter().position(|h| h.eq_ignore_ascii_case(name));
    let (name_i, next_i, last_i, status_i, cmd_i, type_i, days_i, time_i) = (
        col("TaskName"), col("Next Run Time"), col("Last Run Time"), col("Status"), col("Task To Run"), col("Schedule Type"), col("Days"), col("Start Time"),
    );
    let get = |row: &Vec<String>, i: Option<usize>| i.and_then(|i| row.get(i)).cloned().unwrap_or_default();
    let mut rows: Vec<ScheduleRow> = vec![];
    for line in lines {
        let row = split_csv(line);
        let name = get(&row, name_i);
        if name == "TaskName" || !name.contains(TASK_FOLDER) || rows.iter().any(|r| r.name == name) {
            continue;
        }
        rows.push(ScheduleRow {
            name: name.trim_start_matches('\\').replace(&format!("{TASK_FOLDER}\\"), ""),
            next_run: get(&row, next_i),
            last_run: get(&row, last_i),
            status: get(&row, status_i),
            command: get(&row, cmd_i),
            schedule: format!("{} {} {}", get(&row, type_i).trim(), get(&row, days_i).trim(), get(&row, time_i).trim()).trim().to_string(),
        });
    }
    Ok(rows)
}

pub fn schedule_delete(name: &str) -> Result<(), String> {
    schtasks(&["/Delete", "/F", "/TN", &format!("{TASK_FOLDER}\\{}", clean_name(name))]).map(|_| ())
}

pub fn schedule_run_now(name: &str) -> Result<(), String> {
    schtasks(&["/Run", "/TN", &format!("{TASK_FOLDER}\\{}", clean_name(name))]).map(|_| ())
}

// ---------------- email ----------------

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct EmailSettings {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub pass: String,
    pub from: String,
    pub to: String,
    /// Slack, Teams or Discord incoming-webhook address (optional).
    #[serde(default)]
    pub webhook: String,
}

/// Posts a short message to Slack, Microsoft Teams or Discord.
pub async fn post_webhook(url: &str, text: &str) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("The chat address must start with https://".into());
    }
    // Microsoft Teams workflows want an "Adaptive Card"; Slack reads "text"; Discord reads "content".
    let teams = ["logic.azure.com", "powerautomate", "powerplatform.com", "webhook.office.com"].iter().any(|h| url.contains(h));
    let body = if teams {
        serde_json::json!({
            "type": "message",
            "attachments": [{
                "contentType": "application/vnd.microsoft.card.adaptive",
                "content": {
                    "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
                    "type": "AdaptiveCard",
                    "version": "1.4",
                    "body": [{ "type": "TextBlock", "text": text, "wrap": true }]
                }
            }]
        })
    } else {
        serde_json::json!({ "text": text, "content": text.chars().take(1900).collect::<String>() })
    };
    let r = reqwest::Client::new().post(url).json(&body).send().await.map_err(|e| format!("Chat message failed: {e}"))?;
    if r.status().is_success() {
        Ok(())
    } else {
        Err(format!("Chat message failed: the chat service answered {}", r.status()))
    }
}

#[derive(Deserialize)]
pub struct OutFile {
    pub name: String,
    pub content: String,
}

pub async fn send_email(s: &EmailSettings, subject: &str, html: &str, text: &str, files: &[OutFile]) -> Result<(), String> {
    if s.host.is_empty() || s.to.trim().is_empty() {
        return Err("Email is not set up yet (Schedule > Email settings).".into());
    }
    let from = if s.from.trim().is_empty() { s.user.trim() } else { s.from.trim() };
    let mut b = Message::builder().from(from.parse().map_err(|_| format!("Sender address is not valid: {from}"))?).subject(subject);
    for to in s.to.split([',', ';']).map(str::trim).filter(|t| !t.is_empty()) {
        b = b.to(to.parse().map_err(|_| format!("Address is not valid: {to}"))?);
    }
    let mut mp = MultiPart::mixed().multipart(MultiPart::alternative().singlepart(SinglePart::plain(text.to_string())).singlepart(SinglePart::html(html.to_string())));
    for f in files {
        let ct = ContentType::parse(if f.name.ends_with(".json") { "application/json" } else { "text/markdown; charset=utf-8" }).map_err(|e| e.to_string())?;
        mp = mp.singlepart(Attachment::new(f.name.clone()).body(f.content.clone(), ct));
    }
    let email = b.multipart(mp).map_err(|e| e.to_string())?;
    let local = s.host == "127.0.0.1" || s.host.eq_ignore_ascii_case("localhost");
    let port = if s.port == 0 { 587 } else { s.port };
    let mut builder = if local {
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&s.host)
    } else if port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&s.host).map_err(|e| e.to_string())?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&s.host).map_err(|e| e.to_string())?
    }
    .port(port);
    if !s.user.is_empty() {
        builder = builder.credentials(Credentials::new(s.user.clone(), s.pass.clone()));
    }
    builder.build().send(email).await.map(|_| ()).map_err(|e| format!("Email failed: {e}"))
}

// ---------------- keep the PC awake during long scans ----------------

pub struct Awake {
    stop: Option<mpsc::Sender<()>>,
}

impl Awake {
    pub fn new() -> Self {
        Awake { stop: None }
    }

    /// Windows ties "stay awake" to a thread, so one thread holds it for the whole scan.
    pub fn set(&mut self, on: bool) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(());
        }
        if !on {
            return;
        }
        let (tx, rx) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            #[cfg(windows)]
            unsafe {
                use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                let _ = rx.recv();
                SetThreadExecutionState(ES_CONTINUOUS);
            }
            #[cfg(not(windows))]
            let _ = rx.recv();
        });
        self.stop = Some(tx);
    }
}
