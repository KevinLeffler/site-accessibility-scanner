//! "Open in Claude Code": puts the fix plan into the site's project folder and opens
//! Claude Code there with a prompt already typed. The person reads it and presses Enter;
//! nothing is ever sent for them.
//!
//! It uses the link Claude Code documents (https://code.claude.com/docs/en/deep-links):
//!     claude-cli://open?cwd=<folder>&q=<text>
//! Claude Code adds that kind of link to the computer the first time a person sends it a
//! message in a terminal. Before that the link does nothing, so it is looked up first.
//!
//! Limits kept here:
//! - The prompt is fixed text. Nothing from the scanned website or from a report file is in
//!   it, so neither can put words in the person's prompt.
//! - Only the known fix-plan files are written, and only into the folder the person picked.
//! - This app never sees, asks for or stores a Claude sign-in.

use crate::{agent::FILES, sched::OutFile, store, App};
use serde::Serialize;
use std::path::{Component, Path};
use tauri::State;

/// Short on purpose: the plan file holds the full rules, and Windows does not open links
/// longer than about 2,000 characters. No quotes, so no terminal can trip over them.
const PROMPT: &str = "Read ACCESSIBILITY-FIXES.md in this folder and follow its section Instructions for the coding agent. \
Work on a copy, such as a new git branch or a duplicate theme. Do not change the live site and do not publish. \
Check that a problem is real before you fix it. Ask me before you change anything a visitor can see.";

const MAX_LINK: usize = 2000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// The link was handed to the computer. False = Claude Code links are not set up here.
    pub opened: bool,
    /// Where the files were written.
    pub folder: String,
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// Claude Code refuses these folders, so say so in plain words before anything is written.
fn check_folder(folder: &str) -> Result<(), String> {
    let p = Path::new(folder);
    if folder.starts_with(r"\\") || folder.starts_with("//") {
        return Err("Claude Code cannot be opened in a network folder. Pick a folder on this computer.".into());
    }
    let hidden = |c: char| c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}');
    if !p.is_absolute() || p.components().any(|c| c == Component::ParentDir) || folder.chars().any(hidden) {
        return Err("Claude Code cannot be opened in this folder. Pick another one.".into());
    }
    if !p.is_dir() {
        return Err(format!("This folder does not exist any more: {folder}"));
    }
    Ok(())
}

fn link(folder: &str) -> Result<String, String> {
    let l = format!("claude-cli://open?cwd={}&q={}", encode(folder), encode(PROMPT));
    if l.len() > MAX_LINK {
        return Err("The path of this folder is too long for a link. Pick a folder with a shorter path.".into());
    }
    Ok(l)
}

/// Has Claude Code added its links to this computer?
#[cfg(windows)]
fn set_up() -> bool {
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, HKEY_CLASSES_ROOT, KEY_READ};
    let path = wide(r"claude-cli\shell\open\command");
    let mut key = std::ptr::null_mut();
    unsafe {
        let ok = RegOpenKeyExW(HKEY_CLASSES_ROOT, path.as_ptr(), 0, KEY_READ, &mut key) == 0;
        if ok {
            RegCloseKey(key);
        }
        ok
    }
}

#[cfg(not(windows))]
fn set_up() -> bool {
    let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else { return false };
    if cfg!(target_os = "macos") {
        return home.join("Applications/Claude Code URL Handler.app").exists();
    }
    let data = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| home.join(".local/share"));
    data.join("applications/claude-code-url-handler.desktop").exists()
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

#[cfg(windows)]
fn open(link: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let (verb, target) = (wide("open"), wide(link));
    let r = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
    // Windows: a value above 32 means it was opened.
    if r as isize > 32 { Ok(()) } else { Err(format!("Windows could not open Claude Code (code {}).", r as isize)) }
}

#[cfg(not(windows))]
fn open(link: &str) -> Result<(), String> {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener).arg(link).spawn().map(|_| ()).map_err(|e| format!("Claude Code could not be opened: {e}"))
}

#[tauri::command(async)]
pub fn claude_open(app: State<'_, App>, folder: String, files: Vec<OutFile>) -> Result<Opened, String> {
    if files.is_empty() || files.iter().any(|f| !FILES.contains(&f.name.as_str())) {
        return Err("Not a fix-plan file.".into());
    }
    check_folder(&folder)?;
    let link = link(&folder)?;
    for f in &files {
        store::write_atomic(&Path::new(&folder).join(&f.name), &f.content)?;
    }
    // Desktop tests run off the screen: never open a real terminal there. The test says
    // whether the links count as set up, and reads the link from a file.
    if crate::quiet_windows() {
        let opened = std::env::var("SITESCAN_TEST_CLAUDE").is_ok_and(|v| v == "1");
        if opened {
            app.store.write("claude-link.txt", &link)?;
        }
        return Ok(Opened { opened, folder });
    }
    if !set_up() {
        return Ok(Opened { opened: false, folder });
    }
    open(&link)?;
    Ok(Opened { opened: true, folder })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_is_encoded_and_short() {
        let l = link("C:\\My Sites\\shop & co 100%").unwrap();
        assert!(l.starts_with("claude-cli://open?cwd=C%3A%5CMy%20Sites%5Cshop%20%26%20co%20100%25&q=Read%20ACCESSIBILITY-FIXES.md%20"));
        assert_eq!(l.matches('&').count(), 1);
        assert!(l.chars().all(|c| c.is_ascii_graphic() && c != '"'));
        assert!(link(&"x".repeat(1900)).is_err());
    }

    #[test]
    fn folders_claude_code_refuses() {
        let dir = std::env::temp_dir();
        let ok = dir.display().to_string();
        assert!(check_folder(&ok).is_ok());
        assert!(check_folder(r"\\server\share").is_err());
        assert!(check_folder("my-site").is_err());
        assert!(check_folder(&dir.join("..").display().to_string()).is_err());
        assert!(check_folder(&format!("{ok}\u{202E}")).is_err());
        assert!(check_folder(&dir.join("no such folder 123").display().to_string()).is_err());
    }
}
