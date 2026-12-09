use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Error, UpdaterExt};

const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

/// Only the macOS distribution build opts into the official release channel.
pub fn start(app: AppHandle) {
    if !app.config().plugins.0.contains_key("updater") {
        return;
    }

    tauri::async_runtime::spawn(async move {
        // Let the app finish opening before any network or installation work.
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            match install_available_update(&app).await {
                Ok(Some(version)) => {
                    let _ = app.emit("lutrino-update-installed", version);
                    // The running process still reports its old version until reopened.
                    break;
                }
                Ok(None) | Err(Error::ReleaseNotFound) => {}
                Err(error) => eprintln!("Lutrino updater: {error}"),
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    });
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
