//! Reports, the resume point of an unfinished scan, and settings live as
//! plain files in the app's data folder (no size limit, survive restarts).

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub struct Store {
    pub root: PathBuf,
}

fn safe_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.len() < 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(id)
    } else {
        Err("bad report id".into())
    }
}

/// Writes to a temp file first so a crash never leaves half a file.
pub fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

impl Store {
    pub fn new(root: PathBuf) -> Self {
        let _ = fs::create_dir_all(root.join("reports"));
        Store { root }
    }

    fn reports(&self) -> PathBuf {
        self.root.join("reports")
    }

    pub fn report_index(&self) -> String {
        fs::read_to_string(self.reports().join("index.json")).unwrap_or_else(|_| "[]".into())
    }

    /// Reports are stored compressed (.json.gz): repeated template problems shrink a lot.
    pub fn report_save(&self, id: &str, json: &str, index_json: &str) -> Result<u64, String> {
        let id = safe_id(id)?;
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        let bytes = enc.finish().map_err(|e| e.to_string())?;
        let path = self.reports().join(format!("{id}.json.gz"));
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        write_atomic(&self.reports().join("index.json"), index_json)?;
        Ok(bytes.len() as u64)
    }

    pub fn report_load(&self, id: &str) -> Result<Option<String>, String> {
        let id = safe_id(id)?;
        let Ok(bytes) = fs::read(self.reports().join(format!("{id}.json.gz"))) else { return Ok(None) };
        let mut text = String::new();
        GzDecoder::new(&bytes[..]).read_to_string(&mut text).map_err(|e| e.to_string())?;
        Ok(Some(text))
    }

    pub fn report_delete(&self, id: &str, index_json: &str) -> Result<(), String> {
        let id = safe_id(id)?;
        let _ = fs::remove_file(self.reports().join(format!("{id}.json.gz")));
        write_atomic(&self.reports().join("index.json"), index_json)
    }

    pub fn checkpoint_save(&self, json: &str) -> Result<(), String> {
        write_atomic(&self.root.join("unfinished-scan.json"), json)
    }

    pub fn checkpoint_load(&self) -> Option<String> {
        fs::read_to_string(self.root.join("unfinished-scan.json")).ok()
    }

    pub fn checkpoint_clear(&self) {
        let _ = fs::remove_file(self.root.join("unfinished-scan.json"));
    }

    pub fn read(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.root.join(name)).ok()
    }

    pub fn write(&self, name: &str, text: &str) -> Result<(), String> {
        write_atomic(&self.root.join(name), text)
    }
}
