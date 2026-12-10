// Rust side of Lutrino. Each package source lives in its own module and
// exposes #[tauri::command] functions that the React UI calls.

mod github;
mod homebrew;
mod icons;
#[cfg(target_os = "macos")]
mod updater;

use tauri::Manager;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Saves the window's place half a second after it stops moving, so it's kept
/// even if the app is killed rather than quit.
fn save_window_state_soon(app: tauri::AppHandle) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LAST: AtomicU64 = AtomicU64::new(0);
    let stamp = LAST.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if LAST.load(Ordering::SeqCst) == stamp {
            let _ = app.save_window_state(StateFlags::all());
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .setup(|app| {
            // Only release builds configure the updater (tauri.release.conf.json);
            // the plugin refuses to load without that config, so dev skips it.
            if app.config().plugins.0.contains_key("updater") {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            updater::start(app.handle().clone());
            Ok(())
        });

    builder
        .plugin(tauri_plugin_opener::init())
        // Reopens the window where it was last, at the same size.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
                save_window_state_soon(window.app_handle().clone());
            }
        })
        .invoke_handler(tauri::generate_handler![
            homebrew::brew_status,
            homebrew::brew_list,
            homebrew::brew_update,
            homebrew::brew_upgrade, homebrew::brew_uninstall, homebrew::brew_pin,
            homebrew::open_app,
            icons::app_icon,
            icons::site_icon,
            github::github_release,
            github::github_install,
            github::github_remove,
            github::github_scan,
            github::existing_paths,
            github::app_version,
            #[cfg(target_os = "macos")]
            updater::set_lutrino_auto_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
