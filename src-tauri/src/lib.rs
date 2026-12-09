// Rust side of Lutrino. Each package source lives in its own module and
// exposes #[tauri::command] functions that the React UI calls.

mod github;
mod homebrew;
mod icons;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
