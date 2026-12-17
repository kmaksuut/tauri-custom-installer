#![no_main]

use libfuzzer_sys::fuzz_target;
use tauri_custom_installer_core::certs::{
    normalize_allowed_scope, normalize_allowed_store, parse_certificate_bytes,
};

fuzz_target!(|data: &[u8]| {
    let _ = parse_certificate_bytes(data);
    if let Ok(s) = std::str::from_utf8(data) {
        let _ = normalize_allowed_store(s);
        let _ = normalize_allowed_scope(s);
    }
});
