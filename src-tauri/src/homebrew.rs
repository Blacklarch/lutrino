//! Homebrew source: finds `brew`, lists installed formulae and casks,
//! refreshes package data and runs upgrades, streaming output to the UI.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

/// Only one Homebrew task (update or upgrade) runs at a time.
static JOB: Mutex<()> = Mutex::new(());

pub const LOG_EVENT: &str = "brew://log";

// ---------- Output types (sent to the UI) ----------

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Formula,
    Cask,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    /// "formula:<token>" or "cask:<token>"
    pub id: String,
    pub token: String,
    pub name: String,
    pub kind: Kind,
    pub version: String,
    /// Newer version available, when outdated.
    pub latest: Option<String>,
    pub desc: Option<String>,
    pub homepage: Option<String>,
    pub pinned: bool,
    pub auto_updates: bool,
    /// False for formulae installed only as another package's dependency.
    pub on_request: bool,
    /// Where it lives on disk: the .app for casks, the opt prefix for formulae.
    pub path: Option<String>,
    /// Unix seconds of the install or last upgrade.
    pub installed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrewStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub job: String,
    pub line: String,
}

// ---------- `brew info --json=v2` input types ----------

#[derive(Deserialize)]
struct InfoV2 {
    #[serde(default)]
    formulae: Vec<Formula>,
    #[serde(default)]
    casks: Vec<Cask>,
}

#[derive(Deserialize)]
struct Formula {
    name: String,
    desc: Option<String>,
    homepage: Option<String>,
    #[serde(default)]
    versions: Versions,
    #[serde(default)]
    installed: Vec<Installed>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    outdated: bool,
}

#[derive(Deserialize, Default)]
struct Versions {
    stable: Option<String>,
}

#[derive(Deserialize)]
struct Installed {
    version: String,
    #[serde(default)]
    installed_on_request: bool,
    time: Option<i64>,
}

#[derive(Deserialize)]
struct Cask {
    token: String,
    #[serde(default)]
    name: Vec<String>,
    desc: Option<String>,
    homepage: Option<String>,
    version: String,
    installed: Option<String>,
    #[serde(default)]
    outdated: bool,
    #[serde(default)]
    pinned: bool,
    auto_updates: Option<bool>,
    installed_time: Option<i64>,
    #[serde(default)]
    artifacts: Vec<serde_json::Value>,
}

// ---------- Finding brew ----------

pub fn find_brew() -> Option<PathBuf> {
    // Apps opened from Finder don't get the shell's PATH, so check the
    // standard install locations first, then PATH.
    let known = [
        "/opt/homebrew/bin/brew",
        "/usr/local/bin/brew",
        "/home/linuxbrew/.linuxbrew/bin/brew",
    ];
    known
        .iter()
        .map(PathBuf::from)
        .chain(
            std::env::var_os("PATH")
                .map(|p| std::env::split_paths(&p).map(|d| d.join("brew")).collect::<Vec<_>>())
                .unwrap_or_default(),
        )
        .find(|p| p.is_file())
}

fn brew_command(brew: &Path) -> Command {
    let mut cmd = Command::new(brew);
    cmd.env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_ENV_HINTS", "1")
        .env("HOMEBREW_NO_COLOR", "1")
        .env("NONINTERACTIVE", "1")
        .stdin(Stdio::null());
    cmd
}

fn require_brew() -> Result<PathBuf, String> {
    find_brew().ok_or_else(|| "Homebrew isn't installed on this computer.".to_string())
}

/// `/opt/homebrew/bin/brew` -> `/opt/homebrew`
fn prefix_of(brew: &Path) -> PathBuf {
    brew.parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("/opt/homebrew"))
}

// ---------- Parsing ----------

fn cask_app_path(artifacts: &[serde_json::Value]) -> Option<String> {
    artifacts.iter().find_map(|a| {
        if let Some(target) = a.get("target").and_then(|t| t.as_str()) {
            if a.get("app").is_some() {
                return Some(target.to_string());
            }
        }
        a.get("app")
            .and_then(|v| v.as_array())
            .and_then(|v| v.first())
            .and_then(|v| v.as_str())
            .map(|app| format!("/Applications/{app}"))
    })
}

pub fn parse_info(json: &str, prefix: &Path) -> Result<Vec<Package>, String> {
    let info: InfoV2 = serde_json::from_str(json).map_err(|e| format!("Couldn't read Homebrew's output: {e}"))?;
    let mut out = Vec::with_capacity(info.formulae.len() + info.casks.len());

    for f in info.formulae {
        let Some(inst) = f.installed.last() else { continue };
        out.push(Package {
            id: format!("formula:{}", f.name),
            token: f.name.clone(),
            name: f.name.clone(),
            kind: Kind::Formula,
            version: inst.version.clone(),
            latest: if f.outdated { f.versions.stable.clone() } else { None },
            desc: f.desc,
            homepage: f.homepage,
            pinned: f.pinned,
            auto_updates: false,
            on_request: f.installed.iter().any(|i| i.installed_on_request),
            path: Some(prefix.join("opt").join(&f.name).to_string_lossy().into_owned()),
            installed_at: inst.time,
        });
    }

    for c in info.casks {
        let version = c.installed.clone().unwrap_or_else(|| c.version.clone());
        out.push(Package {
            id: format!("cask:{}", c.token),
            name: c.name.first().cloned().unwrap_or_else(|| c.token.clone()),
            token: c.token,
            kind: Kind::Cask,
            latest: if c.outdated && c.version != version { Some(c.version) } else { None },
            version,
            desc: c.desc,
            homepage: c.homepage,
            pinned: c.pinned,
            auto_updates: c.auto_updates.unwrap_or(false),
            on_request: true,
            path: cask_app_path(&c.artifacts),
            installed_at: c.installed_time,
        });
    }

    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

/// Package tokens only ever contain these characters; this also stops a
/// value being read as a command-line flag.
fn valid_token(t: &str) -> bool {
    !t.is_empty()
        && !t.starts_with('-')
        && t.chars().all(|c| c.is_ascii_alphanumeric() || "-_.@+/".contains(c))
}

/// Splits UI ids into (formulae, casks).
pub fn split_ids(ids: &[String]) -> Result<(Vec<String>, Vec<String>), String> {
    let (mut formulae, mut casks) = (Vec::new(), Vec::new());
    for id in ids {
        let (kind, token) = id.split_once(':').ok_or_else(|| format!("Unknown package id: {id}"))?;
        if !valid_token(token) {
            return Err(format!("Invalid package name: {token}"));
        }
        match kind {
            "formula" => formulae.push(token.to_string()),
            "cask" => casks.push(token.to_string()),
            _ => return Err(format!("Unknown package id: {id}")),
        }
    }
    Ok((formulae, casks))
}

// ---------- Running ----------

/// Runs a brew command, sending each output line to the UI.
fn run_streaming(app: &AppHandle, job: &str, mut cmd: Command) -> Result<(), String> {
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start Homebrew: {e}"))?;

    let stderr = child.stderr.take();
    let app_err = app.clone();
    let job_err = job.to_string();
    let err_thread = std::thread::spawn(move || {
        let mut tail: Vec<String> = Vec::new();
        if let Some(s) = stderr {
            for line in BufReader::new(s).lines().map_while(Result::ok) {
                let _ = app_err.emit(LOG_EVENT, LogLine { job: job_err.clone(), line: line.clone() });
                tail.push(line);
                if tail.len() > 8 {
                    tail.remove(0);
                }
            }
        }
        tail
    });

    if let Some(s) = child.stdout.take() {
        for line in BufReader::new(s).lines().map_while(Result::ok) {
            let _ = app.emit(LOG_EVENT, LogLine { job: job.to_string(), line });
        }
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    let tail = err_thread.join().unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        let msg = tail.iter().rev().find(|l| l.contains("Error")).cloned().or_else(|| tail.last().cloned());
        Err(msg.unwrap_or_else(|| format!("Homebrew exited with {status}")))
    }
}

fn with_job<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = JOB.try_lock().map_err(|_| "Another Homebrew task is still running.".to_string())?;
    f()
}

// ---------- Commands ----------

#[tauri::command]
pub async fn brew_status() -> BrewStatus {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(brew) = find_brew() else {
            return BrewStatus { installed: false, path: None, version: None };
        };
        let version = brew_command(&brew)
            .arg("--version")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.lines().next().map(|l| l.trim_start_matches("Homebrew ").to_string()));
        BrewStatus { installed: true, path: Some(brew.to_string_lossy().into_owned()), version }
    })
    .await
    .unwrap_or(BrewStatus { installed: false, path: None, version: None })
}

#[tauri::command]
pub async fn brew_list() -> Result<Vec<Package>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let brew = require_brew()?;
        let out = brew_command(&brew)
            .args(["info", "--json=v2", "--installed"])
            .output()
            .map_err(|e| format!("Couldn't run Homebrew: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        parse_info(&String::from_utf8_lossy(&out.stdout), &prefix_of(&brew))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `brew update`: refreshes Homebrew's package data so new versions show up.
#[tauri::command]
pub async fn brew_update(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_job(|| {
            let brew = require_brew()?;
            let mut cmd = brew_command(&brew);
            cmd.arg("update");
            run_streaming(&app, "update", cmd)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `brew upgrade` for the given ids ("formula:x", "cask:y").
#[tauri::command]
pub async fn brew_upgrade(app: AppHandle, ids: Vec<String>, cleanup: Option<bool>) -> Result<(), String> {
    let (formulae, casks) = split_ids(&ids)?;
    // Homebrew removes old versions after upgrading unless told not to.
    let keep_old = cleanup == Some(false);
    tauri::async_runtime::spawn_blocking(move || {
        with_job(|| {
            let brew = require_brew()?;
            let cmd_for = |kind: &str, tokens: &[String]| {
                let mut cmd = brew_command(&brew);
                if keep_old {
                    cmd.env("HOMEBREW_NO_INSTALL_CLEANUP", "1");
                }
                cmd.arg("upgrade").arg(kind).args(tokens);
                cmd
            };
            if !formulae.is_empty() {
                run_streaming(&app, "upgrade", cmd_for("--formula", &formulae))?;
            }
            if !casks.is_empty() {
                run_streaming(&app, "upgrade", cmd_for("--cask", &casks))?;
            }
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Uninstalls packages. `zap` also removes an app's settings, caches and
/// other files it left around (casks only).
#[tauri::command]
pub async fn brew_uninstall(app: AppHandle, ids: Vec<String>, zap: bool) -> Result<(), String> {
    let (formulae, casks) = split_ids(&ids)?;
    tauri::async_runtime::spawn_blocking(move || {
        with_job(|| {
            let brew = require_brew()?;
            if !formulae.is_empty() {
                let mut cmd = brew_command(&brew);
                cmd.args(["uninstall", "--formula"]).args(&formulae);
                run_streaming(&app, "uninstall", cmd)?;
            }
            if !casks.is_empty() {
                let mut cmd = brew_command(&brew);
                cmd.args(["uninstall", "--cask"]);
                if zap {
                    cmd.arg("--zap");
                }
                cmd.args(&casks);
                run_streaming(&app, "uninstall", cmd)?;
            }
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Pins or unpins a formula, which holds it at its current version.
/// Homebrew can't pin casks; Lutrino keeps its own hold for those.
#[tauri::command]
pub async fn brew_pin(id: String, pin: bool) -> Result<(), String> {
    let (formulae, casks) = split_ids(std::slice::from_ref(&id))?;
    if !casks.is_empty() || formulae.len() != 1 {
        return Err("Only command-line tools can be pinned in Homebrew.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        with_job(|| {
            let brew = require_brew()?;
            let out = brew_command(&brew)
                .arg(if pin { "pin" } else { "unpin" })
                .arg(&formulae[0])
                .output()
                .map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens an installed app bundle.
#[tauri::command]
pub async fn open_app(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.extension().and_then(|e| e.to_str()) != Some("app") || !p.exists() {
        return Err(format!("Not an installed app: {path}"));
    }
    Command::new("open").arg(&p).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "formulae": [
        {"name":"ripgrep","desc":"Search tool","homepage":"https://x","versions":{"stable":"14.1.1"},
         "installed":[{"version":"14.1.0","installed_on_request":true,"time":100}],"pinned":false,"outdated":true},
        {"name":"pcre2","desc":null,"homepage":null,"versions":{"stable":"10.45"},
         "installed":[{"version":"10.45","installed_on_request":false,"time":50}],"pinned":true,"outdated":false}
      ],
      "casks": [
        {"token":"obsidian","name":["Obsidian"],"desc":"Notes","homepage":"https://obsidian.md","version":"1.9.4",
         "installed":"1.9.2","outdated":true,"pinned":false,"auto_updates":true,"installed_time":200,
         "artifacts":[{"app":["Obsidian.app"],"target":"/Applications/Obsidian.app"},{"zap":[]}]}
      ]
    }"#;

    #[test]
    fn parses_formulae_and_casks() {
        let pkgs = parse_info(SAMPLE, Path::new("/opt/homebrew")).unwrap();
        assert_eq!(pkgs.len(), 3);
        let obs = pkgs.iter().find(|p| p.id == "cask:obsidian").unwrap();
        assert_eq!(obs.name, "Obsidian");
        assert_eq!(obs.version, "1.9.2");
        assert_eq!(obs.latest.as_deref(), Some("1.9.4"));
        assert_eq!(obs.path.as_deref(), Some("/Applications/Obsidian.app"));
        let rg = pkgs.iter().find(|p| p.id == "formula:ripgrep").unwrap();
        assert_eq!(rg.latest.as_deref(), Some("14.1.1"));
        assert_eq!(rg.path.as_deref(), Some("/opt/homebrew/opt/ripgrep"));
        let dep = pkgs.iter().find(|p| p.id == "formula:pcre2").unwrap();
        assert!(!dep.on_request && dep.pinned && dep.latest.is_none());
    }

    #[test]
    fn rejects_bad_ids() {
        assert!(split_ids(&["formula:--force".into()]).is_err());
        assert!(split_ids(&["tap:x".into()]).is_err());
        let (f, c) = split_ids(&["formula:node@22".into(), "cask:visual-studio-code".into()]).unwrap();
        assert_eq!((f, c), (vec!["node@22".to_string()], vec!["visual-studio-code".to_string()]));
    }

    /// Reads this machine's real Homebrew data, if brew is installed. Read-only.
    #[test]
    fn lists_real_install() {
        let Some(brew) = find_brew() else { return };
        let out = brew_command(&brew).args(["info", "--json=v2", "--installed"]).output().unwrap();
        let pkgs = parse_info(&String::from_utf8_lossy(&out.stdout), &prefix_of(&brew)).unwrap();
        assert!(!pkgs.is_empty());
        for p in &pkgs {
            eprintln!("{:?} {} {} latest={:?} on_request={} path={:?}", p.kind, p.name, p.version, p.latest, p.on_request, p.path);
        }
    }
}
