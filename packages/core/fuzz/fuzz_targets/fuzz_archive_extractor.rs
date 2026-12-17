#![no_main]

use std::io::Cursor;
use libfuzzer_sys::fuzz_target;
use tauri_custom_installer_core::extractor::extract_payload_staged;

fuzz_target!(|data: &[u8]| {
    let dir = std::env::temp_dir().join("tci-fuzz-extract");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(staged) = extract_payload_staged(Cursor::new(data), &dir, Some(1024 * 1024), |_| {}) {
        drop(staged);
    }
    let _ = std::fs::remove_dir_all(&dir);
});
