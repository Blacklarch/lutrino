use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, UpdaterExt};
use tokio::sync::watch;

const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

/// Only the macOS distribution build opts into the official release channel.
pub fn start(app: AppHandle) {
    if !app.config().plugins.0.contains_key("updater") {
        return;
    }

    // Wait for the webview to load the saved preference before checking.
    let (sender, mut preference) = watch::channel(false);
    app.manage(sender);
    tauri::async_runtime::spawn(async move {
        while preference.wait_for(|enabled| *enabled).await.is_ok() {
            tokio::select! {
                biased;
                _ = preference.wait_for(|enabled| !*enabled) => {},
                version = run_enabled(&app) => {
                    let _ = app.emit("lutrino-update-installed", version);
                    // The running process still reports its old version until reopened.
                    break;
                },
            }
        }
    });
}

#[tauri::command]
pub fn set_lutrino_auto_update(app: AppHandle, enabled: bool) {
    if let Some(preference) = app.try_state::<watch::Sender<bool>>() {
        let _ = preference.send(enabled);
    }
}

async fn run_enabled(app: &AppHandle) -> String {
    tokio::time::sleep(Duration::from_secs(5)).await;
    loop {
        match install_available_update(app).await {
            Ok(Some(version)) => return version,
            Ok(None) | Err(Error::ReleaseNotFound) => {}
            Err(error) => eprintln!("Lutrino updater: {error}"),
        }
        tokio::time::sleep(CHECK_INTERVAL).await;
    }
}

async fn install_available_update(app: &AppHandle) -> tauri_plugin_updater::Result<Option<String>> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(60))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version > current
        })
        .build()?;
    let Some(update) = updater.check().await? else {
        return Ok(None);
    };
    update.download_and_install(|_, _| {}, || {}).await?;
    Ok(Some(update.version))
}
