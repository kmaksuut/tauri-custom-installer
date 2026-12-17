#![no_main]

use libfuzzer_sys::fuzz_target;
use tauri_custom_installer_core::footer::{
    inspect_runtime_pin_bytes, parse_v4_sigblock, TciFooter,
};

fuzz_target!(|data: &[u8]| {
    let _ = TciFooter::from_bytes(data);
    let _ = TciFooter::from_v3_bytes(data);
    let _ = TciFooter::from_v4_bytes(data);
    let _ = parse_v4_sigblock(data);
    let _ = inspect_runtime_pin_bytes(data);
});
