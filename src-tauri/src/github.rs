//! GitHub releases source: looks up a repo's latest release, picks the
//! download that fits this Mac, and installs it. Apps (.app inside a .dmg,
//! .zip or tarball) go to /Applications (or ~/Applications when that isn't
//! writable); a bare command-line tool goes to ~/.local/bin.
//!
//! Network calls go through the system's curl, so Lutrino needs no HTTP stack.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

use crate::homebrew::{LogLine, LOG_EVENT};

/// One GitHub install at a time.
static JOB: Mutex<()> = Mutex::new(());
const JOB_NAME: &str = "github";

// ---------- Output types ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// Fits this Mac (right OS, and right or universal architecture).
    pub fits: bool,
    /// Higher is a better match; only meaningful when `fits`.
    pub score: i32,
    /// Plain description, such as "macOS · Apple silicon · disk image".
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    /// "owner/name"
    pub repo: String,
    pub name: String,
    pub description: Option<String>,
    pub homepage: Option<String>,
    pub tag: String,
    /// The tag without a leading "v".
    pub version: String,
    pub prerelease: bool,
    pub published_at: Option<String>,
    pub html_url: String,
    pub notes: Option<String>,
    /// Downloads for this Mac first, best match first.
    pub assets: Vec<Asset>,
    /// How many downloads are for other systems (hidden in the UI).
    pub other_count: usize,
    /// A published checksum file, when there is one.
    pub checksum_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    /// "app", "cli" or "pkg" (handed to macOS Installer).
    pub kind: String,
    pub path: Option<String>,
}

// ---------- GitHub API input ----------

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    name: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    published_at: Option<String>,
    html_url: String,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Deserialize)]
struct ApiAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Deserialize)]
struct ApiRepo {
    name: String,
    description: Option<String>,
    homepage: Option<String>,
}

// ---------- Repo names ----------

/// Accepts "owner/name", "github.com/owner/name", full URLs and links into
/// the repo (releases pages, .git), and returns "owner/name".
pub fn parse_repo(input: &str) -> Result<String, String> {
    let s = input.trim().trim_end_matches('/');
    let s = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(s);
    let s = s.strip_prefix("www.").unwrap_or(s);
    let rest = match s.strip_prefix("github.com/") {
        Some(r) => r,
        None if s.contains('.') && s.split('/').next().is_some_and(|h| h.contains('.')) => {
            return Err("Only GitHub links are supported for now.".into())
        }
        None => s,
    };
    let mut parts = rest.split('/');
    let (Some(owner), Some(name)) = (parts.next(), parts.next()) else {
        return Err("Paste a GitHub repo, like github.com/owner/name.".into());
    };
    let name = name.trim_end_matches(".git");
    let ok = |p: &str| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && p != "." && p != "..";
    if !ok(owner) || !ok(name) {
        return Err("That doesn't look like a GitHub repo.".into());
    }
    Ok(format!("{owner}/{name}"))
}

// ---------- Picking a download ----------

#[derive(PartialEq, Clone, Copy)]
enum Arch {
    Arm,
    Intel,
    Universal,
    Unknown,
}

fn host_arch() -> Arch {
    match std::env::consts::ARCH {
        "aarch64" => Arch::Arm,
        "x86_64" => Arch::Intel,
        _ => Arch::Unknown,
    }
}

fn has_word(name: &str, words: &[&str]) -> bool {
    // Split on anything that isn't a letter or digit so "arm64" in
    // "app-arm64.dmg" matches but "darwin" doesn't match inside a longer word.
    name.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|w| words.contains(&w))
}

fn is_side_file(n: &str) -> bool {
    const EXT: [&str; 14] = [
        ".sha256", ".sha512", ".sha1", ".md5", ".sig", ".asc", ".pem", ".sbom", ".json", ".txt", ".blockmap", ".yml",
        ".yaml", ".intoto.jsonl",
    ];
    EXT.iter().any(|e| n.ends_with(e)) || n.contains("checksum") || n.contains("sha256sum")
}

/// Rates a download for a Mac of the given architecture.
fn rate(name: &str, host: Arch) -> (bool, i32, String) {
    let n = name.to_ascii_lowercase();
    if is_side_file(&n) {
        return (false, 0, "checksum or signature".into());
    }
    let (kind, kind_score) = if n.ends_with(".dmg") {
        ("disk image", 20)
    } else if n.ends_with(".pkg") {
        ("installer package", 5)
    } else if n.ends_with(".zip") {
        ("zip", 15)
    } else if n.ends_with(".tar.gz") || n.ends_with(".tgz") || n.ends_with(".tar.xz") || n.ends_with(".tar.bz2") {
        ("tar archive", 12)
    } else if !n.contains('.') || n.rsplit('.').next().is_some_and(|e| e.len() > 5) {
        ("program", 4)
    } else {
        return (false, 0, "other".into());
    };

    let other_os = has_word(&n, &["linux", "windows", "win", "win32", "win64", "android", "freebsd", "netbsd", "openbsd"])
        || n.ends_with(".exe")
        || n.ends_with(".msi")
        || n.ends_with(".deb")
        || n.ends_with(".rpm")
        || n.ends_with(".appimage");
    let mac = has_word(&n, &["mac", "macos", "osx", "darwin", "apple", "macosx"]) || n.ends_with(".dmg") || n.ends_with(".pkg");
    if other_os && !mac {
        return (false, 0, "other system".into());
    }

    let arch = if has_word(&n, &["universal", "universal2"]) {
        Arch::Universal
    } else if has_word(&n, &["arm64", "aarch64", "arm", "silicon", "m1"]) {
        Arch::Arm
    } else if has_word(&n, &["x86", "x64", "amd64", "intel", "x86_64"]) || n.contains("x86_64") {
        Arch::Intel
    } else {
        Arch::Unknown
    };
    if host != Arch::Unknown && (arch == Arch::Arm || arch == Arch::Intel) && arch != host {
        return (false, 0, "other architecture".into());
    }

    let mut score = kind_score;
    score += if mac { 100 } else { 0 };
    score += match arch {
        a if a == host && a != Arch::Unknown => 30,
        Arch::Universal => 25,
        _ => 10,
    };
    let arch_label = match arch {
        Arch::Arm => "Apple silicon",
        Arch::Intel => "Intel",
        Arch::Universal => "Universal",
        Arch::Unknown => "",
    };
    let mut note = vec![if mac { "macOS" } else { "Any system" }];
    if !arch_label.is_empty() {
        note.push(arch_label);
    }
    note.push(kind);
    // A download with no system in its name is only a guess.
    (mac || kind != "program", score, note.join(" · "))
}

fn rank(assets: Vec<ApiAsset>, host: Arch) -> (Vec<Asset>, usize, Option<String>) {
    let checksum_url = assets
        .iter()
        .find(|a| {
            let n = a.name.to_ascii_lowercase();
            n.contains("checksum") || n.contains("sha256sum") || n == "sha256sums" || n.ends_with("sha256.txt")
        })
        .map(|a| a.browser_download_url.clone());
    let mut fit: Vec<Asset> = Vec::new();
    let mut other = 0;
    for a in assets {
        let (fits, score, note) = rate(&a.name, host);
        if fits {
            fit.push(Asset { name: a.name, url: a.browser_download_url, size: a.size, fits, score, note });
        } else if !is_side_file(&a.name.to_ascii_lowercase()) {
            other += 1;
        }
    }
    fit.sort_by(|a, b| b.score.cmp(&a.score).then(a.name.cmp(&b.name)));
    (fit, other, checksum_url)
}

// ---------- Talking to GitHub ----------

/// A GitHub token lifts the limit from 60 lookups an hour to 5,000. Taken from
/// GITHUB_TOKEN / GH_TOKEN, or from the GitHub CLI if you're signed in to it.
fn token() -> Option<&'static str> {
    static TOKEN: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    TOKEN
        .get_or_init(|| {
            for var in ["GITHUB_TOKEN", "GH_TOKEN"] {
                if let Ok(t) = std::env::var(var) {
                    if !t.trim().is_empty() {
                        return Some(t.trim().to_string());
                    }
                }
            }
            ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"].iter().find(|p| Path::new(p).exists()).and_then(|gh| {
                let out = Command::new(gh).args(["auth", "token"]).output().ok()?;
                let t = String::from_utf8_lossy(&out.stdout).trim().to_string();
                (out.status.success() && !t.is_empty()).then_some(t)
            })
        })
        .as_deref()
}

/// A curl request to GitHub. A token never goes in curl's arguments, which any
/// process on the Mac can read (`ps`): it's written to curl's stdin as a config
/// file instead (`--config -`). Without a token the command is plain curl.
struct Curl {
    cmd: Command,
    /// curl config lines to send on stdin; only set when there's a token.
    config: Option<String>,
}

impl Curl {
    fn new(token: Option<&str>) -> Self {
        let mut cmd = Command::new("/usr/bin/curl");
        cmd.args(["-sS", "-L", "--max-time", "30", "-H", "User-Agent: Lutrino", "-H", "Accept: application/vnd.github+json"]);
        let config = token.map(|t| {
            cmd.args(["--config", "-"]);
            // curl config syntax: a quoted value, with \ and " escaped.
            let value = format!("Authorization: Bearer {t}").replace('\\', "\\\\").replace('"', "\\\"");
            format!("header = \"{value}\"\n")
        });
        Curl { cmd, config }
    }

    fn arg(&mut self, a: impl AsRef<std::ffi::OsStr>) -> &mut Self {
        self.cmd.arg(a);
        self
    }

    fn args<I: IntoIterator<Item = S>, S: AsRef<std::ffi::OsStr>>(&mut self, a: I) -> &mut Self {
        self.cmd.args(a);
        self
    }

    fn output(&mut self) -> std::io::Result<std::process::Output> {
        let Some(config) = &self.config else {
            return self.cmd.output();
        };
        use std::io::Write;
        use std::process::Stdio;
        let mut child = self.cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        let written = child.stdin.take().map(|mut stdin| stdin.write_all(config.as_bytes()));
        // stdin is closed here, so curl sees the end of its config.
        let out = child.wait_with_output()?;
        if let Some(Err(e)) = written {
            return Err(e);
        }
        Ok(out)
    }
}

fn curl() -> Curl {
    Curl::new(token())
}

/// GitHub's answers, kept with their ETag. Asking again with the ETag gets
/// "304 Not Modified" when nothing changed, which a signed-in lookup gets free.
fn etag_cache_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/Caches/com.lutrino.app/github-etags.json"))
}

type EtagCache = HashMap<String, (String, String)>;

fn etag_cache() -> &'static Mutex<EtagCache> {
    static CACHE: std::sync::OnceLock<Mutex<EtagCache>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        let saved = etag_cache_path()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        Mutex::new(saved)
    })
}

fn save_etag_cache(cache: &EtagCache) {
    if let Some(p) = etag_cache_path() {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(t) = serde_json::to_string(cache) {
            let _ = std::fs::write(p, t);
        }
    }
}

/// When GitHub's hourly limit runs out: the Unix time it resets, if known.
static LIMITED_UNTIL: Mutex<u64> = Mutex::new(0);

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn limit_message(reset: u64) -> String {
    let mins = reset.saturating_sub(now_secs()).div_ceil(60).max(1);
    let wait = if mins >= 60 { "an hour".to_string() } else if mins == 1 { "a minute".to_string() } else { format!("{mins} minutes") };
    let fix = if token().is_some() { "" } else { " Signing in to the GitHub CLI (gh auth login) raises the limit." };
    format!("GitHub's limit of lookups an hour has been reached. Try again in {wait}.{fix}")
}

fn get_json(url: &str) -> Result<(u16, String), String> {
    // Don't spend more lookups while GitHub is refusing them.
    let until = *LIMITED_UNTIL.lock().unwrap();
    if until > now_secs() {
        return Err(limit_message(until));
    }
    let cached = etag_cache().lock().unwrap().get(url).cloned();
    let mut c = curl();
    if let Some((etag, _)) = &cached {
        c.arg("-H").arg(format!("If-None-Match: {etag}"));
    }
    let out = c
        .args(["-w", "\n%{http_code}\t%header{etag}\t%header{x-ratelimit-remaining}\t%header{x-ratelimit-reset}"])
        .arg(url)
        .output()
        .map_err(|e| format!("Couldn't reach GitHub: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Couldn't reach GitHub. {}", err.trim().trim_start_matches("curl: ")));
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let (body, meta) = text.rsplit_once('\n').unwrap_or(("", &text));
    let mut meta = meta.split('\t');
    let code: u16 = meta.next().unwrap_or("").trim().parse().unwrap_or(0);
    let etag = meta.next().unwrap_or("").trim().to_string();
    let remaining = meta.next().unwrap_or("").trim().to_string();
    let reset: u64 = meta.next().unwrap_or("").trim().parse().unwrap_or(0);

    if (code == 403 || code == 429) && (remaining == "0" || body.contains("rate limit")) {
        let reset = if reset > 0 { reset } else { now_secs() + 15 * 60 };
        *LIMITED_UNTIL.lock().unwrap() = reset;
        return Err(limit_message(reset));
    }
    if code == 304 {
        if let Some((_, body)) = cached {
            return Ok((200, body));
        }
    }
    if code == 200 && !etag.is_empty() {
        let mut cache = etag_cache().lock().unwrap();
        cache.insert(url.to_string(), (etag, body.to_string()));
        save_etag_cache(&cache);
    }
    Ok((code, body.to_string()))
}

fn api_error(code: u16, repo: &str) -> String {
    match code {
        404 => format!("No releases found for {repo}."),
        _ => format!("GitHub answered with an error ({code})."),
    }
}

/// `details` also fetches the repo's description and homepage: worth a second
/// lookup when adding an app, not on every update check.
fn fetch_release(repo: &str, prerelease: bool, details: bool) -> Result<Release, String> {
    let api = format!("https://api.github.com/repos/{repo}");
    let release: ApiRelease = if prerelease {
        let (code, body) = get_json(&format!("{api}/releases?per_page=15"))?;
        if code != 200 {
            return Err(api_error(code, repo));
        }
        let list: Vec<ApiRelease> = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        list.into_iter().find(|r| !r.draft).ok_or_else(|| format!("{repo} has no releases yet."))?
    } else {
        let (code, body) = get_json(&format!("{api}/releases/latest"))?;
        if code != 200 {
            return Err(api_error(code, repo));
        }
        serde_json::from_str(&body).map_err(|e| e.to_string())?
    };

    // Description and homepage are nice to have; a failure here isn't fatal.
    let info: Option<ApiRepo> = details
        .then(|| get_json(&api).ok())
        .flatten()
        .filter(|(c, _)| *c == 200)
        .and_then(|(_, b)| serde_json::from_str(&b).ok());

    let (assets, other_count, checksum_url) = rank(release.assets, host_arch());
    let repo_name = info.as_ref().map(|i| i.name.clone()).unwrap_or_else(|| repo.split('/').nth(1).unwrap_or(repo).to_string());
    let name = pretty_name(&repo_name);
    Ok(Release {
        repo: repo.to_string(),
        name,
        description: info.as_ref().and_then(|i| i.description.clone()).filter(|d| !d.trim().is_empty()),
        homepage: info.and_then(|i| i.homepage).filter(|h| !h.trim().is_empty()),
        version: release.tag_name.trim_start_matches(['v', 'V']).to_string(),
        tag: release.tag_name,
        prerelease: release.prerelease,
        published_at: release.published_at,
        html_url: release.html_url,
        notes: release.body.map(|b| b.chars().take(4000).collect()).filter(|b: &String| !b.trim().is_empty()),
        assets,
        other_count,
        checksum_url,
    })
    .map(|mut r| {
        if let Some(n) = release.name.filter(|n| !n.trim().is_empty()) {
            // Release titles like "LocalSend v1.17.0" give a nicer app name.
            let first = n.split_whitespace().next().unwrap_or("");
            if first.eq_ignore_ascii_case(&repo_name) {
                r.name = first.to_string();
            }
        }
        r
    })
}

/// "localsend" → "Localsend", "obs-studio" → "Obs Studio". The installed
/// app's own name replaces this after installing.
fn pretty_name(repo: &str) -> String {
    repo.split(['-', '_'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

// ---------- Installing ----------

fn log(app: &AppHandle, line: impl Into<String>) {
    let _ = app.emit(LOG_EVENT, LogLine { job: JOB_NAME.into(), line: line.into() });
}

fn run(cmd: &mut Command, what: &str) -> Result<String, String> {
    finish(cmd.output(), what)
}

fn run_curl(c: &mut Curl, what: &str) -> Result<String, String> {
    finish(c.output(), what)
}

fn finish(out: std::io::Result<std::process::Output>, what: &str) -> Result<String, String> {
    let out = out.map_err(|e| format!("Couldn't {what}: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(format!("Couldn't {what}. {}", err.trim()))
    }
}

fn sha256(file: &Path) -> Result<String, String> {
    let out = run(Command::new("/usr/bin/shasum").args(["-a", "256"]).arg(file), "check the download")?;
    Ok(out.split_whitespace().next().unwrap_or("").to_ascii_lowercase())
}

/// Finds this file's hash in a checksum list ("<hash>  <name>" lines, or a
/// file holding just one hash).
fn expected_hash(list: &str, name: &str) -> Option<String> {
    let is_hash = |s: &str| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit());
    for line in list.lines() {
        let mut parts = line.split_whitespace();
        let (Some(h), rest) = (parts.next(), parts.collect::<Vec<_>>().join(" ")) else { continue };
        if is_hash(h) && rest.trim_start_matches('*').trim_start_matches("./") == name {
            return Some(h.to_ascii_lowercase());
        }
    }
    let only: Vec<&str> = list.split_whitespace().filter(|s| is_hash(s)).collect();
    (only.len() == 1 && list.lines().count() <= 2).then(|| only[0].to_ascii_lowercase())
}

/// Every .app at the top two levels of a folder.
fn find_apps(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else { return found };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().is_some_and(|x| x == "app") && p.is_dir() {
            found.push(p);
        } else if p.is_dir() && !p.is_symlink() {
            if let Ok(sub) = std::fs::read_dir(&p) {
                found.extend(sub.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "app") && p.is_dir()));
            }
        }
    }
    found
}

fn find_pkg(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "pkg"))
}

/// Executables in an unpacked archive, the one named like the repo first.
fn find_programs(dir: &Path, repo_name: &str) -> Vec<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let mut found = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            let Ok(meta) = std::fs::symlink_metadata(&p) else { continue };
            if meta.is_dir() {
                if depth < 3 && p.extension().is_none_or(|x| x != "app") {
                    stack.push((p, depth + 1));
                }
            } else if meta.is_file() && meta.permissions().mode() & 0o111 != 0 {
                found.push(p);
            }
        }
    }
    let want = repo_name.to_ascii_lowercase();
    found.sort_by_key(|p| p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase() != want).unwrap_or(true));
    found
}

fn home() -> Result<PathBuf, String> {
    std::env::var_os("HOME").map(PathBuf::from).ok_or_else(|| "Couldn't find your home folder.".into())
}

/// Moves a file or app to the Trash, so a replaced or removed app can be
/// brought back.
fn to_trash(path: &Path) -> Result<(), String> {
    let trash = home()?.join(".Trash");
    let name = path.file_name().ok_or("Nothing to move.")?.to_string_lossy().to_string();
    let mut dest = trash.join(&name);
    let mut n = 2;
    while dest.exists() {
        dest = trash.join(format!("{name} {n}"));
        n += 1;
    }
    std::fs::rename(path, &dest).or_else(|_| {
        // Different disk: copy, then remove.
        run(Command::new("/usr/bin/ditto").arg(path).arg(&dest), "move it to the Trash")?;
        std::fs::remove_dir_all(path).or_else(|_| std::fs::remove_file(path)).map_err(|e| e.to_string())
    })
}

fn applications_dir() -> Result<PathBuf, String> {
    let system = PathBuf::from("/Applications");
    let probe = system.join(".lutrino-write-test");
    if std::fs::write(&probe, b"").is_ok() {
        let _ = std::fs::remove_file(probe);
        return Ok(system);
    }
    let user = home()?.join("Applications");
    std::fs::create_dir_all(&user).map_err(|e| e.to_string())?;
    Ok(user)
}

/// An app Lutrino may replace: a top-level .app in /Applications or ~/Applications.
fn replaceable(path: &Path) -> bool {
    let Ok(home) = home() else { return false };
    path.extension().is_some_and(|x| x == "app")
        && !path.components().any(|c| c == std::path::Component::ParentDir)
        && (path.parent() == Some(Path::new("/Applications")) || path.parent() == Some(&home.join("Applications")))
}

fn install_app(app: &AppHandle, src: &Path, replace: Option<&Path>) -> Result<PathBuf, String> {
    // Updating an app that's already here: install next to it, and retire it
    // even if the new version's bundle is named differently.
    let dir = match replace.filter(|p| replaceable(p) && p.exists()) {
        Some(old) => old.parent().unwrap().to_path_buf(),
        None => applications_dir()?,
    };
    let dest = dir.join(src.file_name().ok_or("Bad app name.")?);
    if let Some(old) = replace.filter(|p| replaceable(p) && p.exists() && *p != dest) {
        log(app, format!("Moving the old {} to the Trash", old.display()));
        to_trash(old)?;
    }
    if dest.exists() {
        log(app, format!("Moving the old {} to the Trash", dest.display()));
        to_trash(&dest)?;
    }
    log(app, format!("Copying to {}", dest.display()));
    run(Command::new("/usr/bin/ditto").arg(src).arg(&dest), "copy the app")?;
    // Mark it as downloaded, as a browser or Homebrew would, so macOS checks
    // its signature the first time it opens.
    let stamp = format!("0081;{:x};Lutrino;", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0));
    let _ = Command::new("/usr/bin/xattr").args(["-w", "com.apple.quarantine", &stamp]).arg(&dest).output();
    Ok(dest)
}

fn install_program(app: &AppHandle, src: &Path, name: &str) -> Result<PathBuf, String> {
    let bin = home()?.join(".local/bin");
    std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
    let dest = bin.join(name);
    if dest.exists() {
        to_trash(&dest)?;
    }
    log(app, format!("Copying to {}", dest.display()));
    std::fs::copy(src, &dest).map_err(|e| format!("Couldn't copy the program: {e}"))?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    Ok(dest)
}

fn safe_file_name(name: &str) -> String {
    name.chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect()
}

fn do_install(app: &AppHandle, repo: &str, asset_name: &str, url: &str, checksum_url: Option<&str>, replace: Option<&Path>) -> Result<Installed, String> {
    if !url.starts_with("https://github.com/") && !url.starts_with("https://objects.githubusercontent.com/") {
        return Err("That download isn't from GitHub.".into());
    }
    let repo_name = repo.split('/').nth(1).unwrap_or(repo);
    let work = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("downloads")
        .join(safe_file_name(repo));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let file = work.join(safe_file_name(asset_name));

    log(app, format!("Downloading {asset_name}"));
    run_curl(curl().args(["--fail", "-o"]).arg(&file).arg(url), "download it")?;

    if let Some(sums) = checksum_url {
        log(app, "Checking the download against the published checksum");
        let list = run_curl(curl().arg("--fail").arg(sums), "download the checksum")?;
        match expected_hash(&list, asset_name) {
            Some(want) if want == sha256(&file)? => log(app, "Checksum matches"),
            Some(_) => return Err("The download doesn't match its published checksum, so it wasn't installed.".into()),
            None => log(app, "No checksum listed for this file; skipping the check"),
        }
    }

    let lower = asset_name.to_ascii_lowercase();
    let unpacked = work.join("unpacked");
    std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;

    if lower.ends_with(".pkg") {
        log(app, "Opening the installer");
        run(Command::new("/usr/bin/open").arg(&file), "open the installer")?;
        return Ok(Installed { kind: "pkg".into(), path: None });
    }

    if lower.ends_with(".dmg") {
        log(app, "Opening the disk image");
        let mount = work.join("mount");
        std::fs::create_dir_all(&mount).map_err(|e| e.to_string())?;
        run(
            Command::new("/usr/bin/hdiutil").args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint"]).arg(&mount).arg(&file),
            "open the disk image",
        )?;
        let result = (|| {
            if let Some(src) = find_apps(&mount).into_iter().next() {
                return install_app(app, &src, replace).map(|p| Installed { kind: "app".into(), path: Some(p.display().to_string()) });
            }
            if let Some(pkg) = find_pkg(&mount) {
                // Copy it out first: the disk image is closed straight after.
                let copy = work.join(pkg.file_name().unwrap());
                run(Command::new("/usr/bin/ditto").arg(&pkg).arg(&copy), "copy the installer")?;
                run(Command::new("/usr/bin/open").arg(&copy), "open the installer")?;
                return Ok(Installed { kind: "pkg".into(), path: None });
            }
            Err("There's no app in this disk image.".to_string())
        })();
        let _ = Command::new("/usr/bin/hdiutil").args(["detach", "-quiet"]).arg(&mount).output();
        return result;
    }

    if lower.ends_with(".zip") {
        log(app, "Unzipping");
        run(Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&file).arg(&unpacked), "unzip it")?;
    } else if lower.contains(".tar.") || lower.ends_with(".tgz") {
        log(app, "Unpacking");
        run(Command::new("/usr/bin/tar").arg("-xf").arg(&file).arg("-C").arg(&unpacked), "unpack it")?;
    } else {
        // A bare program.
        let p = install_program(app, &file, repo_name)?;
        return Ok(Installed { kind: "cli".into(), path: Some(p.display().to_string()) });
    }

    if let Some(src) = find_apps(&unpacked).into_iter().next() {
        let p = install_app(app, &src, replace)?;
        return Ok(Installed { kind: "app".into(), path: Some(p.display().to_string()) });
    }
    if let Some(prog) = find_programs(&unpacked, repo_name).into_iter().next() {
        let name = prog.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| repo_name.into());
        let p = install_program(app, &prog, &name)?;
        return Ok(Installed { kind: "cli".into(), path: Some(p.display().to_string()) });
    }
    Err("Couldn't find an app or program in this download.".into())
}


// ---------- Finding apps already on this Mac ----------

/// An installed app whose releases are published on GitHub.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub name: String,
    pub path: String,
    pub version: Option<String>,
    pub repo: String,
    /// How the repo was found: "homebrew" (its catalog downloads this app
    /// from GitHub releases) or "updater" (the app's own update feed).
    pub via: String,
    pub description: Option<String>,
}

/// "github.com/owner/repo" (also raw.githubusercontent.com and owner.github.io/repo) in a URL.
fn repo_in_url(url: &str) -> Option<String> {
    let rest = url.split("://").nth(1)?;
    let mut parts = rest.split(['/', '?', '#']);
    let host = parts.next()?.to_ascii_lowercase();
    let (owner, name) = if host == "github.com" || host == "www.github.com" || host == "raw.githubusercontent.com" {
        (parts.next()?.to_string(), parts.next()?.to_string())
    } else if let Some(owner) = host.strip_suffix(".github.io") {
        (owner.to_string(), parts.next()?.to_string())
    } else {
        return None;
    };
    parse_repo(&format!("{owner}/{name}")).ok()
}

struct CatalogEntry {
    repo: String,
    desc: Option<String>,
    /// The cask's text (artifacts, cleanup paths), to tell apart casks that
    /// install an app of the same name: those paths name the bundle id.
    text: String,
}

/// Reads Homebrew's local copy of its cask catalog (no network) and maps each
/// app bundle name to a GitHub repo, when the cask downloads from GitHub releases.
fn catalog_index() -> std::collections::HashMap<String, Vec<CatalogEntry>> {
    let mut map = std::collections::HashMap::new();
    let cache = std::env::var_os("HOMEBREW_CACHE")
        .map(PathBuf::from)
        .or_else(|| home().ok().map(|h| h.join("Library/Caches/Homebrew")));
    let Some(cache) = cache else { return map };

    // Newer Homebrew keeps one combined file; older versions a cask file.
    let mut files: Vec<PathBuf> = std::fs::read_dir(cache.join("api/internal"))
        .map(|d| d.flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().ends_with(".jws.json")).collect())
        .unwrap_or_default();
    files.push(cache.join("api/cask.jws.json"));

    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let Ok(outer) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        let payload = match outer.get("payload") {
            Some(serde_json::Value::String(s)) => serde_json::from_str(s).unwrap_or(serde_json::Value::Null),
            Some(v) => v.clone(),
            None => outer,
        };
        // New format: {"casks": {token: {...}}}; old: [{...}, ...]
        let casks: Vec<&serde_json::Value> = match (&payload.get("casks"), &payload) {
            (Some(serde_json::Value::Object(m)), _) => m.values().collect(),
            (_, serde_json::Value::Array(a)) => a.iter().collect(),
            _ => continue,
        };
        for c in casks {
            let url = c.get("url").and_then(|u| u.as_str()).or_else(|| c.pointer("/url_args/0").and_then(|u| u.as_str())).unwrap_or("");
            // Only casks that download from GitHub releases: those can be updated from there.
            if !url.contains("github.com/") || !url.contains("/releases/download/") {
                continue;
            }
            let Some(repo) = repo_in_url(url) else { continue };
            let desc = c.get("desc").and_then(|d| d.as_str()).map(String::from);
            let mut apps: Vec<String> = Vec::new();
            for a in c.get("raw_artifacts").and_then(|a| a.as_array()).into_iter().flatten() {
                if a.get(0).and_then(|k| k.as_str()) == Some(":app") {
                    apps.extend(a.get(1).and_then(|v| v.as_array()).into_iter().flatten().filter_map(|n| n.as_str().map(String::from)));
                }
            }
            for a in c.get("artifacts").and_then(|a| a.as_array()).into_iter().flatten() {
                apps.extend(a.get("app").and_then(|v| v.as_array()).into_iter().flatten().filter_map(|n| n.as_str().map(String::from)));
            }
            let text = c.to_string().to_ascii_lowercase();
            for app in apps {
                map.entry(app).or_insert_with(Vec::new).push(CatalogEntry { repo: repo.clone(), desc: desc.clone(), text: text.clone() });
            }
        }
        if !map.is_empty() {
            break;
        }
    }
    map
}

fn plist_value(app: &Path, key: &str) -> Option<String> {
    let out = Command::new("/usr/bin/plutil").args(["-extract", key, "raw", "-o", "-"]).arg(app.join("Contents/Info.plist")).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|v| !v.is_empty())
}

fn scan() -> Vec<Found> {
    let catalog = catalog_index();
    let mut dirs = vec![PathBuf::from("/Applications")];
    if let Ok(h) = home() {
        dirs.push(h.join("Applications"));
    }
    let mut found = Vec::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut apps: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "app")).collect();
        apps.sort();
        for app in apps {
            let file = app.file_name().unwrap().to_string_lossy().to_string();
            let entry = catalog.get(&file).and_then(|list| {
                if list.len() == 1 {
                    return list.first();
                }
                // Several casks install an app by this name: use the one that
                // mentions this app's bundle id, or none if that's unclear.
                let id = plist_value(&app, "CFBundleIdentifier")?.to_ascii_lowercase();
                let hits: Vec<&CatalogEntry> = list.iter().filter(|c| c.text.contains(&id)).collect();
                (hits.len() == 1).then(|| hits[0])
            });
            let (repo, via, description) = if let Some(c) = entry {
                (c.repo.clone(), "homebrew", c.desc.clone())
            } else if let Some(r) = plist_value(&app, "SUFeedURL").and_then(|u| repo_in_url(&u)) {
                (r, "updater", None)
            } else {
                continue;
            };
            found.push(Found {
                name: plist_value(&app, "CFBundleDisplayName").or_else(|| plist_value(&app, "CFBundleName")).unwrap_or_else(|| file.trim_end_matches(".app").to_string()),
                version: plist_value(&app, "CFBundleShortVersionString"),
                path: app.display().to_string(),
                repo,
                via: via.into(),
                description,
            });
        }
    }
    found
}

/// Installed apps (in /Applications and ~/Applications) that publish their
/// releases on GitHub. Reads only local files.
#[tauri::command]
pub async fn github_scan() -> Result<Vec<Found>, String> {
    tauri::async_runtime::spawn_blocking(scan).await.map_err(|e| e.to_string())
}

// ---------- Commands ----------

#[tauri::command]
pub async fn github_release(repo: String, prerelease: bool, details: Option<bool>) -> Result<Release, String> {
    let repo = parse_repo(&repo)?;
    tauri::async_runtime::spawn_blocking(move || fetch_release(&repo, prerelease, details.unwrap_or(true)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn github_install(
    app: AppHandle,
    repo: String,
    asset_name: String,
    url: String,
    checksum_url: Option<String>,
    replace: Option<String>,
) -> Result<Installed, String> {
    let repo = parse_repo(&repo)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = JOB.try_lock().map_err(|_| "Another download is still running.".to_string())?;
        do_install(&app, &repo, &asset_name, &url, checksum_url.as_deref(), replace.as_deref().map(Path::new))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Moves an app or program Lutrino installed to the Trash. Only paths in the
/// places Lutrino installs to are accepted.
#[tauri::command]
pub async fn github_remove(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let home = home()?;
    let allowed = (p.extension().is_some_and(|x| x == "app")
        && (p.parent() == Some(Path::new("/Applications")) || p.parent() == Some(&home.join("Applications"))))
        || p.parent() == Some(&home.join(".local/bin"));
    if !allowed || p.components().any(|c| c == std::path::Component::ParentDir) {
        return Err("Lutrino can only remove what it installed.".into());
    }
    if !p.exists() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || to_trash(&p)).await.map_err(|e| e.to_string())?
}

/// Which of these paths are still on disk (tracked apps can be deleted in Finder).
#[tauri::command]
pub fn existing_paths(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|p| Path::new(p).exists()).collect()
}

/// The version an installed app reports, so a tracked app updated by itself
/// (Sparkle and the like) isn't shown as out of date.
#[tauri::command]
pub async fn app_version(path: String) -> Option<String> {
    let plist = PathBuf::from(path).join("Contents/Info.plist");
    let out = Command::new("/usr/bin/plutil").args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"]).arg(plist).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_repo_links() {
        for s in ["localsend/localsend", "github.com/localsend/localsend", "https://github.com/localsend/localsend/releases", "https://www.github.com/localsend/localsend.git"] {
            assert_eq!(parse_repo(s).unwrap(), "localsend/localsend", "{s}");
        }
        assert!(parse_repo("gitlab.com/a/b").is_err());
        assert!(parse_repo("justone").is_err());
        assert!(parse_repo("a/..").is_err());
    }

    fn names(list: &[&str], host: Arch) -> Vec<String> {
        let assets = list.iter().map(|n| ApiAsset { name: n.to_string(), browser_download_url: format!("https://github.com/x/{n}"), size: 1 }).collect();
        rank(assets, host).0.into_iter().map(|a| a.name).collect()
    }

    #[test]
    fn picks_the_mac_download() {
        let localsend = [
            "LocalSend-1.17.0-linux-x86-64.AppImage",
            "LocalSend-1.17.0-linux-x86-64.deb",
            "LocalSend-1.17.0-windows-x86-64.exe",
            "LocalSend-1.17.0-windows-x86-64.zip",
            "LocalSend-1.17.0.dmg",
            "latest-mac.yml",
        ];
        assert_eq!(names(&localsend, Arch::Arm), ["LocalSend-1.17.0.dmg"]);

        let ripgrep = [
            "ripgrep-14.1.1-aarch64-apple-darwin.tar.gz",
            "ripgrep-14.1.1-aarch64-apple-darwin.tar.gz.sha256",
            "ripgrep-14.1.1-x86_64-apple-darwin.tar.gz",
            "ripgrep-14.1.1-x86_64-unknown-linux-musl.tar.gz",
            "ripgrep-14.1.1-x86_64-pc-windows-msvc.zip",
        ];
        assert_eq!(names(&ripgrep, Arch::Arm), ["ripgrep-14.1.1-aarch64-apple-darwin.tar.gz"]);
        assert_eq!(names(&ripgrep, Arch::Intel), ["ripgrep-14.1.1-x86_64-apple-darwin.tar.gz"]);

        let app = ["App-arm64.dmg", "App-x64.dmg", "App-universal.zip", "App-Setup.exe"];
        assert_eq!(names(&app, Arch::Arm), ["App-arm64.dmg", "App-universal.zip"]);
    }

    #[test]
    fn finds_repos_in_urls() {
        assert_eq!(repo_in_url("https://github.com/a/b/releases/latest/download/appcast.xml").as_deref(), Some("a/b"));
        assert_eq!(repo_in_url("https://raw.githubusercontent.com/a/b/main/appcast.xml").as_deref(), Some("a/b"));
        assert_eq!(repo_in_url("https://owner.github.io/app/appcast.xml").as_deref(), Some("owner/app"));
        assert_eq!(repo_in_url("https://example.org/appcast.xml"), None);
    }

    /// Reads this Mac's apps and Homebrew catalog. Local files only.
    #[test]
    fn scans_installed_apps() {
        for f in scan() {
            eprintln!("{} {:?} -> {} ({})", f.name, f.version, f.repo, f.via);
        }
    }

    #[test]
    fn reads_checksum_lists() {
        let h = "a".repeat(64);
        assert_eq!(expected_hash(&format!("{h}  app.dmg\n{}  other.zip", "b".repeat(64)), "app.dmg"), Some(h.clone()));
        assert_eq!(expected_hash(&format!("{h} *app.dmg"), "app.dmg"), Some(h.clone()));
        assert_eq!(expected_hash(&format!("{h}\n"), "whatever"), Some(h));
        assert_eq!(expected_hash("nothing here", "app.dmg"), None);
    }

    /// Looks up a real repo. Read-only; skipped when offline or rate limited.
    /// Serves one request on localhost and returns its request line and headers.
    fn capture_one_request(mut c: Curl) -> (String, std::process::Output) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/check", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut req = Vec::new();
            let mut buf = [0u8; 1024];
            while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = conn.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&buf[..n]);
            }
            conn.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").unwrap();
            String::from_utf8_lossy(&req).to_string()
        });
        let out = c.arg(&url).output().unwrap();
        (server.join().unwrap(), out)
    }

    fn arg_list(c: &Curl) -> Vec<String> {
        c.cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect()
    }

    #[test]
    fn sends_a_token_without_putting_it_in_arguments() {
        // A dummy token, with a quote and backslash to exercise config escaping.
        let token = r#"dummy_token_123"\end"#;
        let c = Curl::new(Some(token));
        let args = arg_list(&c);
        assert!(args.iter().all(|a| !a.contains("dummy_token")), "token leaked into arguments: {args:?}");
        assert!(args.windows(2).any(|w| w == ["--config", "-"]));

        let (request, out) = capture_one_request(c);
        assert!(out.status.success(), "curl failed: {}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "ok");
        assert!(
            request.lines().any(|l| l == format!("Authorization: Bearer {token}")),
            "header missing or altered in request:\n{request}"
        );
        assert!(request.contains("User-Agent: Lutrino"));
    }

    #[test]
    fn anonymous_requests_are_unchanged() {
        let c = Curl::new(None);
        assert!(c.config.is_none());
        // Exactly the arguments curl got before tokens moved to stdin.
        assert_eq!(
            arg_list(&c),
            ["-sS", "-L", "--max-time", "30", "-H", "User-Agent: Lutrino", "-H", "Accept: application/vnd.github+json"]
        );

        let (request, out) = capture_one_request(c);
        assert!(out.status.success(), "curl failed: {}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "ok");
        assert!(!request.to_ascii_lowercase().contains("authorization"), "anonymous request sent auth:\n{request}");
        assert!(request.contains("Accept: application/vnd.github+json"));
    }

    #[test]
    fn reuses_cached_answers() {
        let url = "https://api.github.com/repos/BurntSushi/ripgrep/releases/latest";
        let first = get_json(url);
        let second = get_json(url);
        match (first, second) {
            (Ok((200, a)), Ok((200, b))) => {
                assert_eq!(a, b);
                assert!(etag_cache().lock().unwrap().contains_key(url));
            }
            // Offline or out of lookups: nothing to check here.
            (a, b) => eprintln!("skipped: {a:?} / {b:?}"),
        }
    }

    #[test]
    fn looks_up_a_real_release() {
        match fetch_release("BurntSushi/ripgrep", false, true) {
            Ok(r) => {
                assert!(!r.tag.is_empty());
                assert!(r.assets.iter().any(|a| a.name.contains("apple-darwin")), "{:?}", r.assets);
            }
            Err(e) => eprintln!("skipped: {e}"),
        }
    }
}
