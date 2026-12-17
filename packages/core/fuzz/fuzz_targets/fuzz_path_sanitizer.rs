#![no_main]

use libfuzzer_sys::fuzz_target;
use tauri_custom_installer_core::commands::{is_allowed_hook_registry_key, validate_external_url};
use tauri_custom_installer_core::extractor::sanitize_archive_entry_path;

fuzz_target!(|data: &[u8]| {
    if let Ok(s) = std::str::from_utf8(data) {
        let _ = sanitize_archive_entry_path(s);
        let _ = validate_external_url(s);
        let _ = is_allowed_hook_registry_key(s);
    }
});
