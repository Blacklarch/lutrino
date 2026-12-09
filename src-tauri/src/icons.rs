//! Real app icons: reads an installed .app's icon and returns it as a
//! PNG data URL, cached on disk so each icon is converted only once.

use base64::{engine::general_purpose::STANDARD, Engine};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

/// Finds the .icns file named in the app's Info.plist.
#[cfg(target_os = "macos")]
fn icns_for(app: &Path) -> Option<PathBuf> {
    let plist = app.join("Contents/Info.plist");
    let out = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIconFile", "raw", "-o", "-"])
        .arg(&plist)
        .output()
        .ok()?;
    let name = String::from_utf8(out.stdout).ok()?.trim().to_string();
    let resources = app.join("Contents/Resources");
    let named = if name.is_empty() {
        None
    } else if name.ends_with(".icns") {
        Some(resources.join(&name))
    } else {
        Some(resources.join(format!("{name}.icns")))
    };
    named
        .filter(|p| p.is_file())
        // Some apps don't name their icon file; try the usual name.
        .or_else(|| Some(resources.join("AppIcon.icns")).filter(|p| p.is_file()))
}

#[cfg(target_os = "macos")]
fn convert(icns: &Path, png: &Path) -> bool {
    Command::new("/usr/bin/sips")
        .args(["-s", "format", "png", "-Z", "128"])
        .arg(icns)
        .arg("--out")
        .arg(png)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn cache_name(app: &Path) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    app.hash(&mut h);
    // Include the bundle's modified time so an updated app gets a fresh icon.
    if let Ok(m) = std::fs::metadata(app).and_then(|m| m.modified()) {
        m.hash(&mut h);
    }
    format!("{:016x}.png", h.finish())
}

/// Returns a data URL for the app's icon, or None when it can't be found
/// (the UI then shows a letter tile).
#[tauri::command]
pub async fn app_icon(handle: AppHandle, path: String) -> Result<Option<String>, String> {
    let app = PathBuf::from(&path);
    if app.extension().and_then(|e| e.to_str()) != Some("app") || !app.is_dir() {
        return Ok(None);
    }
    let cache = handle
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("icons");

    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
        let png = cache.join(cache_name(&app));

        if !png.is_file() {
            #[cfg(target_os = "macos")]
            {
                let Some(icns) = icns_for(&app) else { return Ok(None) };
                if !convert(&icns, &png) {
                    return Ok(None);
                }
            }
            #[cfg(not(target_os = "macos"))]
            return Ok(None);
        }

        let bytes = std::fs::read(&png).map_err(|e| e.to_string())?;
        Ok(Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes))))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- Icons from a project's website ----------
//
// Command-line tools and dependencies have no app icon, so these come from
// the project's homepage: the owner's avatar for GitHub-hosted projects,
// otherwise the site's touch icon or favicon. Results (including "none
// found") are cached on disk, so each site is asked at most once a week.

const MIN_PX: u32 = 32;
const MISS_TTL: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 3600);

fn fetch(url: &str, max_bytes: u64) -> Option<Vec<u8>> {
    let out = Command::new("/usr/bin/curl")
        .args(["-sS", "-L", "--fail", "--max-time", "8", "--max-filesize"])
        .arg(max_bytes.to_string())
        .args(["-H", "User-Agent: Mozilla/5.0 (Macintosh) Lutrino"])
        .arg(url)
        .output()
        .ok()?;
    (out.status.success() && !out.stdout.is_empty()).then_some(out.stdout)
}

/// "https://github.com/owner/repo..." → the owner's avatar.
fn github_avatar(homepage: &str) -> Option<String> {
    let rest = homepage.split("://").nth(1)?.trim_start_matches("www.");
    let rest = rest.strip_prefix("github.com/")?;
    let owner = rest.split('/').next().filter(|o| !o.is_empty())?;
    owner
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
        .then(|| format!("https://github.com/{owner}.png?size=128"))
}

/// The origin ("https://host") of a URL.
fn origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next().filter(|h| !h.is_empty())?;
    Some(format!("{scheme}://{host}"))
}

/// Resolves an href found on a page against that page's URL.
fn resolve(base: &str, href: &str) -> Option<String> {
    let href = href.trim().replace("&amp;", "&");
    if href.starts_with("data:") || href.is_empty() {
        return None;
    }
    if href.starts_with("http://") || href.starts_with("https://") {
        return Some(href);
    }
    if let Some(r) = href.strip_prefix("//") {
        return Some(format!("{}:{r}", base.split(':').next()?));
    }
    if href.starts_with('/') {
        return Some(format!("{}{href}", origin(base)?));
    }
    let dir = match base.rfind('/') {
        Some(i) if i > base.find("://").map(|j| j + 2).unwrap_or(0) => &base[..=i],
        _ => return Some(format!("{}/{href}", origin(base)?)),
    };
    Some(format!("{dir}{href}"))
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(name) {
        let at = from + i;
        let before_ok = at == 0 || !lower.as_bytes()[at - 1].is_ascii_alphanumeric() && lower.as_bytes()[at - 1] != b'-';
        let after = lower[at + name.len()..].trim_start();
        if before_ok && after.starts_with('=') {
            let start = tag.len() - after.len() + 1;
            let v = tag[start..].trim_start();
            let (q, body) = match v.chars().next()? {
                c @ ('"' | '\'') => (Some(c), &v[1..]),
                _ => (None, v),
            };
            let end = match q {
                Some(c) => body.find(c)?,
                None => body.find(|c: char| c.is_whitespace() || c == '>').unwrap_or(body.len()),
            };
            return Some(body[..end].to_string());
        }
        from = at + name.len();
    }
    None
}

/// Icon links declared in a page, best first: touch icons, then large icons.
fn icon_links(html: &str, base: &str) -> Vec<String> {
    let mut found: Vec<(i32, String)> = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find("<link") {
        let start = from + i;
        let end = lower[start..].find('>').map(|e| start + e).unwrap_or(lower.len());
        let tag = &html[start..end];
        from = end;
        let rel = attr(tag, "rel").unwrap_or_default().to_ascii_lowercase();
        if !rel.split_whitespace().any(|r| r == "icon" || r == "apple-touch-icon" || r == "apple-touch-icon-precomposed") {
            continue;
        }
        let Some(url) = attr(tag, "href").and_then(|h| resolve(base, &h)) else { continue };
        let px: i32 = attr(tag, "sizes")
            .and_then(|s| s.split(['x', 'X']).next().and_then(|n| n.trim().parse().ok()))
            .unwrap_or(0);
        let svg = url.to_ascii_lowercase().split('?').next().unwrap_or("").ends_with(".svg");
        let score = if rel.contains("apple-touch-icon") { 1000 } else { 0 } + px.min(512) + if svg { 400 } else { 0 };
        found.push((score, url));
        if found.len() > 20 {
            break;
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().map(|(_, u)| u).collect()
}

enum Img {
    Svg,
    Raster,
}

fn sniff(bytes: &[u8]) -> Option<Img> {
    let head = &bytes[..bytes.len().min(512)];
    if head.starts_with(b"\x89PNG") || head.starts_with(b"\xFF\xD8\xFF") || head.starts_with(b"GIF8") || head.starts_with(b"\0\0\x01\0")
        || (head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP"))
    {
        return Some(Img::Raster);
    }
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    (text.contains("<svg")).then_some(Img::Svg)
}

/// Converts a downloaded raster icon to a PNG of at most 128px, or None when
/// it's too small to look good at tile size.
fn to_png(src: &Path, out: &Path) -> bool {
    let Ok(info) = Command::new("/usr/bin/sips").args(["-g", "pixelWidth"]).arg(src).output() else { return false };
    let width: u32 = String::from_utf8_lossy(&info.stdout)
        .lines()
        .find_map(|l| l.trim().strip_prefix("pixelWidth:").and_then(|n| n.trim().parse().ok()))
        .unwrap_or(0);
    if width < MIN_PX {
        return false;
    }
    convert(src, out)
}

fn site_icon_uncached(homepage: &str, work: &Path) -> Option<(Vec<u8>, &'static str)> {
    let mut candidates: Vec<String> = Vec::new();
    if let Some(a) = github_avatar(homepage) {
        candidates.push(a);
    } else {
        if let Some(html) = fetch(homepage, 2_000_000) {
            candidates.extend(icon_links(&String::from_utf8_lossy(&html), homepage));
        }
        if let Some(o) = origin(homepage) {
            candidates.push(format!("{o}/apple-touch-icon.png"));
            candidates.push(format!("{o}/favicon.ico"));
        }
    }
    for url in candidates.into_iter().take(6) {
        let Some(bytes) = fetch(&url, 3_000_000) else { continue };
        match sniff(&bytes) {
            Some(Img::Svg) => {
                // Shown through <img>, where SVG can't run scripts.
                if bytes.len() < 400_000 {
                    return Some((bytes, "image/svg+xml"));
                }
            }
            Some(Img::Raster) => {
                let raw = work.join("download");
                let png = work.join("out.png");
                if std::fs::write(&raw, &bytes).is_ok() && to_png(&raw, &png) {
                    if let Ok(b) = std::fs::read(&png) {
                        return Some((b, "image/png"));
                    }
                }
            }
            None => {}
        }
    }
    None
}

/// An icon for a package from its homepage, as a data URL, or None.
#[tauri::command]
pub async fn site_icon(handle: AppHandle, homepage: String) -> Result<Option<String>, String> {
    if !(homepage.starts_with("https://") || homepage.starts_with("http://")) {
        return Ok(None);
    }
    let cache = handle.path().app_cache_dir().map_err(|e| e.to_string())?.join("site-icons");
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
        let mut h = std::collections::hash_map::DefaultHasher::new();
        homepage.hash(&mut h);
        let key = format!("{:016x}", h.finish());
        let (png, svg, miss) = (cache.join(format!("{key}.png")), cache.join(format!("{key}.svg")), cache.join(format!("{key}.none")));

        let read = |p: &Path, mime: &str| std::fs::read(p).ok().map(|b| format!("data:{mime};base64,{}", STANDARD.encode(b)));
        if png.is_file() {
            return Ok(read(&png, "image/png"));
        }
        if svg.is_file() {
            return Ok(read(&svg, "image/svg+xml"));
        }
        let fresh_miss = std::fs::metadata(&miss)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age < MISS_TTL);
        if fresh_miss {
            return Ok(None);
        }

        let work = std::env::temp_dir().join(format!("lutrino-site-icon-{key}"));
        let _ = std::fs::create_dir_all(&work);
        let found = site_icon_uncached(&homepage, &work);
        let _ = std::fs::remove_dir_all(&work);
        Ok(match found {
            Some((bytes, mime)) => {
                let _ = std::fs::write(if mime == "image/png" { &png } else { &svg }, &bytes);
                let _ = std::fs::remove_file(&miss);
                Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
            }
            None => {
                let _ = std::fs::write(&miss, b"");
                None
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod site_tests {
    use super::*;

    #[test]
    fn finds_icon_links() {
        let html = r#"<head><link rel="icon" href="/favicon-16.png" sizes="16x16"><LINK REL="apple-touch-icon" HREF='/apple.png'>
            <link href="img/logo.svg" rel="icon" type="image/svg+xml"></head>"#;
        assert_eq!(
            icon_links(html, "https://example.org/docs/index.html"),
            ["https://example.org/apple.png", "https://example.org/docs/img/logo.svg", "https://example.org/favicon-16.png"]
        );
    }

    #[test]
    fn github_homepages_use_the_avatar() {
        assert_eq!(github_avatar("https://github.com/BurntSushi/ripgrep").as_deref(), Some("https://github.com/BurntSushi.png?size=128"));
        assert_eq!(github_avatar("https://example.org"), None);
    }

    /// Fetches a real icon. Network only; skipped when offline.
    #[test]
    fn fetches_a_real_icon() {
        let work = std::env::temp_dir().join("lutrino-site-icon-test");
        let _ = std::fs::create_dir_all(&work);
        for page in ["https://github.com/BurntSushi/ripgrep", "https://jqlang.org/", "https://www.python.org/"] {
            match site_icon_uncached(page, &work) {
                Some((b, mime)) => eprintln!("{page}: {mime}, {} bytes", b.len()),
                None => eprintln!("{page}: none"),
            }
        }
        let _ = std::fs::remove_dir_all(work);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// Converts a real installed app's icon, if one is present. Read-only
    /// apart from a file in the system temp folder.
    #[test]
    fn converts_an_installed_icon() {
        let Some(app) = std::fs::read_dir("/Applications")
            .ok()
            .and_then(|d| d.flatten().map(|e| e.path()).find(|p| icns_for(p).is_some()))
        else {
            return;
        };
        let out = std::env::temp_dir().join("lutrino-icon-test.png");
        assert!(convert(&icns_for(&app).unwrap(), &out), "sips failed for {app:?}");
        assert!(std::fs::metadata(&out).unwrap().len() > 1000);
        let _ = std::fs::remove_file(out);
    }
}
