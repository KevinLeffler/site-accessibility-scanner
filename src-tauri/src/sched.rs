//! Scheduled scans (Task Scheduler on Windows, launchd on Mac, cron on Linux), the start-up job a scheduled
//! run passes on the command line, report emails, and keeping the computer awake.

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

// ---------------- scheduled scans ----------------
//
// Windows: Task Scheduler (schtasks). Mac: a launchd agent per schedule in
// ~/Library/LaunchAgents, so the scan opens in the signed-in user's session.
// Linux: one crontab line per schedule, marked with "# sitescan:".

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

fn clean_name(s: &str) -> String {
    let n: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ' ' { c } else { '-' }).collect();
    n.trim().chars().take(60).collect()
}

/// The program a scheduled run starts. Inside an AppImage the running file sits in a
/// temporary mount, so use the AppImage itself.
pub fn app_path() -> Result<String, String> {
    if let Some(a) = std::env::var_os("APPIMAGE") {
        return Ok(a.to_string_lossy().to_string());
    }
    std::env::current_exe().map(|p| p.display().to_string()).map_err(|e| e.to_string())
}

/// Checks the form and returns the arguments a scheduled run is started with.
fn job_args(s: &NewSchedule) -> Result<Vec<String>, String> {
    if s.url.contains('"') || s.url.contains('\'') || s.url.chars().any(char::is_whitespace) || !(s.url.starts_with("http://") || s.url.starts_with("https://")) {
        return Err("The website address must start with http:// or https:// and have no spaces or quotes.".into());
    }
    if !["daily", "weekly", "monthly"].contains(&s.freq.as_str()) {
        return Err("Pick daily, weekly or monthly".into());
    }
    if clean_name(&s.name).is_empty() {
        return Err("Give the schedule a name.".into());
    }
    let level = match s.level.as_str() { "A" | "AA" | "AAA" => s.level.as_str(), _ => "AA" };
    let scope = match s.scope.as_str() { "site" | "folder" | "page" | "links" => s.scope.as_str(), _ => "site" };
    let mut a: Vec<String> = vec!["--scan".into(), s.url.clone(), "--pages".into(), s.pages.min(1_000_000).to_string(), "--level".into(), level.into(), "--scope".into(), scope.into()];
    if s.email {
        a.push("--email".into());
    }
    Ok(a)
}

/// "02:30" -> (2, 30)
#[allow(dead_code)]
fn hour_min(t: &str) -> Result<(u32, u32), String> {
    let (h, m) = t.split_once(':').ok_or("Pick a time like 02:30")?;
    let (h, m): (u32, u32) = (h.trim().parse().map_err(|_| "Pick a time like 02:30")?, m.trim().parse().map_err(|_| "Pick a time like 02:30")?);
    if h > 23 || m > 59 {
        return Err("Pick a time like 02:30".into());
    }
    Ok((h, m))
}

#[allow(dead_code)]
const DAYS: [&str; 7] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/// Sunday = 0, as cron and launchd count.
#[allow(dead_code)]
fn weekday(d: &str) -> u32 {
    DAYS.iter().position(|x| x.eq_ignore_ascii_case(d)).unwrap_or(1) as u32
}

/// "Weekly MON 02:30", shown in the list.
#[allow(dead_code)]
fn schedule_text(s: &NewSchedule, h: u32, m: u32) -> String {
    match s.freq.as_str() {
        "daily" => format!("Daily {h:02}:{m:02}"),
        "weekly" => format!("Weekly {} {h:02}:{m:02}", DAYS[weekday(&s.day) as usize]),
        _ => format!("Monthly day {} {h:02}:{m:02}", s.date.clamp(1, 28)),
    }
}

#[allow(dead_code)]
fn run(cmd: &mut Command, what: &str) -> Result<String, String> {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().map_err(|e| format!("could not run {what}: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        Ok(text)
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { text.trim().to_string() } else { err })
    }
}

// ----- Windows -----

#[cfg(windows)]
fn schtasks(args: &[&str]) -> Result<String, String> {
    run(Command::new("schtasks").args(args), "Task Scheduler")
}

#[cfg(windows)]
pub fn schedule_create(s: NewSchedule) -> Result<String, String> {
    let args = job_args(&s)?;
    let mut run_line = format!("\"{}\"", app_path()?);
    for a in &args {
        if a.starts_with("--") { run_line.push_str(&format!(" {a}")) } else { run_line.push_str(&format!(" \"{a}\"")) }
    }
    if run_line.len() > 260 {
        return Err("The website address is too long for Task Scheduler (shorten it).".into());
    }
    let task = format!("{TASK_FOLDER}\\{}", clean_name(&s.name));
    let mut a: Vec<String> = vec!["/Create".into(), "/F".into(), "/TN".into(), task.clone(), "/TR".into(), run_line, "/ST".into(), s.time.clone()];
    match s.freq.as_str() {
        "daily" => a.extend(["/SC".into(), "DAILY".into()]),
        "weekly" => a.extend(["/SC".into(), "WEEKLY".into(), "/D".into(), s.day.to_uppercase()]),
        _ => a.extend(["/SC".into(), "MONTHLY".into(), "/D".into(), s.date.clamp(1, 28).to_string()]),
    }
    let refs: Vec<&str> = a.iter().map(|x| x.as_str()).collect();
    schtasks(&refs)?;
    Ok(task)
}

#[cfg(windows)]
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

#[cfg(windows)]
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

#[cfg(windows)]
pub fn schedule_delete(name: &str) -> Result<(), String> {
    schtasks(&["/Delete", "/F", "/TN", &format!("{TASK_FOLDER}\\{}", clean_name(name))]).map(|_| ())
}

#[cfg(windows)]
pub fn schedule_run_now(name: &str) -> Result<(), String> {
    schtasks(&["/Run", "/TN", &format!("{TASK_FOLDER}\\{}", clean_name(name))]).map(|_| ())
}

// ----- Mac (launchd) -----

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::path::PathBuf;

    const PREFIX: &str = "org.siteaccessibilityscanner.scan.";

    fn agents_dir() -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
        Ok(PathBuf::from(home).join("Library/LaunchAgents"))
    }

    fn uid() -> Result<String, String> {
        Ok(run(Command::new("id").arg("-u"), "id")?.trim().to_string())
    }

    fn label(name: &str) -> String {
        let slug: String = clean_name(name).chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
        format!("{PREFIX}{slug}")
    }

    fn esc(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    }

    fn unesc(s: &str) -> String {
        s.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    }

    /// The text of <key>KEY</key><string>VALUE</string>.
    fn value(xml: &str, key: &str) -> String {
        let k = format!("<key>{key}</key>");
        xml.find(&k)
            .and_then(|i| {
                let rest = &xml[i + k.len()..];
                let a = rest.find("<string>")? + 8;
                let b = rest[a..].find("</string>")? + a;
                Some(unesc(&rest[a..b]))
            })
            .unwrap_or_default()
    }

    fn bootout(lbl: &str) {
        if let Ok(u) = uid() {
            let _ = run(Command::new("launchctl").args(["bootout", &format!("gui/{u}/{lbl}")]), "launchctl");
        }
    }

    pub fn create(s: NewSchedule) -> Result<String, String> {
        let args = job_args(&s)?;
        let (h, m) = hour_min(&s.time)?;
        let name = clean_name(&s.name);
        let lbl = label(&name);
        let mut prog = format!("<string>{}</string>", esc(&app_path()?));
        for a in &args {
            prog.push_str(&format!("<string>{}</string>", esc(a)));
        }
        let mut when = format!("<key>Hour</key><integer>{h}</integer><key>Minute</key><integer>{m}</integer>");
        match s.freq.as_str() {
            "weekly" => when.push_str(&format!("<key>Weekday</key><integer>{}</integer>", weekday(&s.day))),
            "monthly" => when.push_str(&format!("<key>Day</key><integer>{}</integer>", s.date.clamp(1, 28))),
            _ => {}
        }
        let xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict>\n<key>Label</key><string>{lbl}</string>\n<key>ProgramArguments</key><array>{prog}</array>\n<key>StartCalendarInterval</key><dict>{when}</dict>\n<key>EnvironmentVariables</key><dict><key>SITESCAN_SCHEDULE_NAME</key><string>{}</string><key>SITESCAN_SCHEDULE_TEXT</key><string>{}</string></dict>\n</dict></plist>\n",
            esc(&name),
            esc(&schedule_text(&s, h, m)),
        );
        let dir = agents_dir()?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("{lbl}.plist"));
        bootout(&lbl);
        std::fs::write(&file, xml).map_err(|e| e.to_string())?;
        run(Command::new("launchctl").args(["bootstrap", &format!("gui/{}", uid()?), &file.display().to_string()]), "launchctl")?;
        Ok(name)
    }

    pub fn list() -> Result<Vec<ScheduleRow>, String> {
        let dir = agents_dir()?;
        let mut rows = vec![];
        let Ok(rd) = std::fs::read_dir(&dir) else { return Ok(rows) };
        for e in rd.flatten() {
            let f = e.file_name().to_string_lossy().to_string();
            if !f.starts_with(PREFIX) || !f.ends_with(".plist") {
                continue;
            }
            let xml = std::fs::read_to_string(e.path()).unwrap_or_default();
            let a = xml.find("<array>").map(|i| i + 7).unwrap_or(0);
            let b = xml.find("</array>").unwrap_or(a);
            let command = unesc(&xml[a..b].replace("</string><string>", " ").replace("<string>", "").replace("</string>", ""));
            rows.push(ScheduleRow {
                name: value(&xml, "SITESCAN_SCHEDULE_NAME"),
                next_run: String::new(),
                last_run: String::new(),
                status: "Ready".into(),
                command,
                schedule: value(&xml, "SITESCAN_SCHEDULE_TEXT"),
            });
        }
        rows.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(rows)
    }

    pub fn delete(name: &str) -> Result<(), String> {
        let lbl = label(name);
        bootout(&lbl);
        let file = agents_dir()?.join(format!("{lbl}.plist"));
        if file.exists() {
            std::fs::remove_file(file).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn run_now(name: &str) -> Result<(), String> {
        run(Command::new("launchctl").args(["kickstart", &format!("gui/{}/{}", uid()?, label(name))]), "launchctl").map(|_| ())
    }
}

#[cfg(target_os = "macos")]
pub fn schedule_create(s: NewSchedule) -> Result<String, String> { mac::create(s) }
#[cfg(target_os = "macos")]
pub fn schedule_list() -> Result<Vec<ScheduleRow>, String> { mac::list() }
#[cfg(target_os = "macos")]
pub fn schedule_delete(name: &str) -> Result<(), String> { mac::delete(name) }
#[cfg(target_os = "macos")]
pub fn schedule_run_now(name: &str) -> Result<(), String> { mac::run_now(name) }

// ----- Linux and other Unix (cron) -----

#[cfg(all(unix, not(target_os = "macos")))]
mod cron {
    use super::*;
    use std::io::Write;
    use std::process::Stdio;

    const MARK: &str = "# sitescan:";

    /// One shell word, safe inside a crontab line (cron turns a bare % into a new line).
    fn word(s: &str) -> String {
        format!("'{}'", s.replace('\'', "'\\''")).replace('%', "\\%")
    }

    fn read() -> Result<Vec<String>, String> {
        let out = Command::new("crontab").arg("-l").output().map_err(|_| {
            "Scheduled scans need cron. Install it (for example the cron or cronie package) and try again.".to_string()
        })?;
        // "no crontab for user" is not an error here.
        Ok(String::from_utf8_lossy(&out.stdout).lines().map(str::to_string).collect())
    }

    fn write(lines: &[String]) -> Result<(), String> {
        let mut child = Command::new("crontab").arg("-").stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("could not run crontab: {e}"))?;
        let mut text = lines.join("\n");
        text.push('\n');
        child.stdin.take().ok_or("crontab has no input")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
    }

    /// (name, schedule text) from a line we wrote.
    fn tag(line: &str) -> Option<(String, String)> {
        let i = line.rfind(MARK)?;
        let rest = &line[i + MARK.len()..];
        let (n, s) = rest.split_once('|').unwrap_or((rest, ""));
        Some((n.trim().to_string(), s.trim().to_string()))
    }

    fn command_of(line: &str) -> String {
        let body = line.rfind(MARK).map(|i| &line[..i]).unwrap_or(line);
        // Skip the five time fields.
        body.split_whitespace().skip(5).collect::<Vec<_>>().join(" ").replace("\\%", "%")
    }

    pub fn create(s: NewSchedule) -> Result<String, String> {
        let args = job_args(&s)?;
        let (h, m) = hour_min(&s.time)?;
        let name = clean_name(&s.name);
        let when = match s.freq.as_str() {
            "daily" => format!("{m} {h} * * *"),
            "weekly" => format!("{m} {h} * * {}", weekday(&s.day)),
            _ => format!("{m} {h} {} * *", s.date.clamp(1, 28)),
        };
        // cron has no screen to open a window on, so pass on this session's.
        let mut env = String::new();
        for k in ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] {
            if let Ok(v) = std::env::var(k) {
                env.push_str(&format!("{k}={} ", word(&v)));
            }
        }
        let mut cmd = format!("{when} env {env}{}", word(&app_path()?));
        for a in &args {
            cmd.push(' ');
            cmd.push_str(&word(a));
        }
        cmd.push_str(&format!(" {MARK}{name}|{}", schedule_text(&s, h, m)));
        let mut lines: Vec<String> = read()?.into_iter().filter(|l| tag(l).map(|(n, _)| n != name).unwrap_or(true)).collect();
        lines.push(cmd);
        write(&lines)?;
        Ok(name)
    }

    pub fn list() -> Result<Vec<ScheduleRow>, String> {
        Ok(read()
            .unwrap_or_default()
            .iter()
            .filter_map(|l| {
                let (name, schedule) = tag(l)?;
                Some(ScheduleRow { name, next_run: String::new(), last_run: String::new(), status: "Ready".into(), command: command_of(l), schedule })
            })
            .collect())
    }

    pub fn delete(name: &str) -> Result<(), String> {
        let name = clean_name(name);
        let lines: Vec<String> = read()?.into_iter().filter(|l| tag(l).map(|(n, _)| n != name).unwrap_or(true)).collect();
        write(&lines)
    }

    pub fn run_now(name: &str) -> Result<(), String> {
        let name = clean_name(name);
        let line = read()?.into_iter().find(|l| tag(l).map(|(n, _)| n == name).unwrap_or(false)).ok_or("That schedule was not found.")?;
        Command::new("sh").arg("-c").arg(command_of(&line)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn schedule_create(s: NewSchedule) -> Result<String, String> { cron::create(s) }
#[cfg(all(unix, not(target_os = "macos")))]
pub fn schedule_list() -> Result<Vec<ScheduleRow>, String> { cron::list() }
#[cfg(all(unix, not(target_os = "macos")))]
pub fn schedule_delete(name: &str) -> Result<(), String> { cron::delete(name) }
#[cfg(all(unix, not(target_os = "macos")))]
pub fn schedule_run_now(name: &str) -> Result<(), String> { cron::run_now(name) }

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

// ---------------- keep the computer awake during long scans ----------------

pub struct Awake {
    stop: Option<mpsc::Sender<()>>,
    #[cfg(unix)]
    child: Option<std::process::Child>,
}

impl Awake {
    pub fn new() -> Self {
        Awake {
            stop: None,
            #[cfg(unix)]
            child: None,
        }
    }

    /// Windows ties "stay awake" to a thread, so one thread holds it for the whole scan.
    /// Mac runs `caffeinate`; Linux asks systemd (`systemd-inhibit`). Either is stopped when the scan ends.
    pub fn set(&mut self, on: bool) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(());
        }
        #[cfg(unix)]
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        if !on {
            return;
        }
        #[cfg(windows)]
        {
            let (tx, rx) = mpsc::channel::<()>();
            std::thread::spawn(move || unsafe {
                use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                let _ = rx.recv();
                SetThreadExecutionState(ES_CONTINUOUS);
            });
            self.stop = Some(tx);
        }
        #[cfg(unix)]
        {
            use std::process::Stdio;
            let pid = std::process::id().to_string();
            let mut cmd = if cfg!(target_os = "macos") {
                let mut c = Command::new("caffeinate");
                c.args(["-i", "-w", &pid]);
                c
            } else {
                let mut c = Command::new("systemd-inhibit");
                c.args(["--what=sleep:idle", "--who=Site Accessibility Scanner", "--why=A website scan is running", "--mode=block", "sleep", "infinity"]);
                c
            };
            // If the tool is missing the scan still runs; the computer may just sleep.
            self.child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
        }
    }
}
