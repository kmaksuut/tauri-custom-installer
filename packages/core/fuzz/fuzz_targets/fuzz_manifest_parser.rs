#![no_main]

use libfuzzer_sys::fuzz_target;
use tauri_custom_installer_core::commands::validate_install_options_bounds;
use tauri_custom_installer_core::models::{AppManifest, InstallManifest, InstallOptions};
use tauri_custom_installer_core::registry::{
    normalize_and_validate_file_extension, normalize_and_validate_url_scheme,
};

fuzz_target!(|data: &[u8]| {
    let _ = serde_json::from_slice::<AppManifest>(data);
    let _ = serde_json::from_slice::<InstallManifest>(data);
    if let Ok(opts) = serde_json::from_slice::<InstallOptions>(data) {
        let _ = validate_install_options_bounds(&opts);
    }
    if let Ok(s) = std::str::from_utf8(data) {
        let _ = normalize_and_validate_url_scheme(s);
        let _ = normalize_and_validate_file_extension(s);
    }
});
