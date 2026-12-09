// Rust side of Lutrino. Each package source lives in its own module and
// exposes #[tauri::command] functions that the React UI calls.

mod github;
mod homebrew;
mod icons;
#[cfg(target_os = "macos")]
mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            updater::start(app.handle().clone());
            Ok(())
        });

    builder
        .plugin(tauri_plugin_opener::init())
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
