fn main() {
    println!("cargo:rerun-if-env-changed=TCI_TRUSTED_PUBKEY_HEX");
    println!("cargo:rerun-if-env-changed=TCI_REQUIRE_PINNED_V3");

    let pubkey_hex = std::env::var("TCI_TRUSTED_PUBKEY_HEX").unwrap_or_default();
    let trimmed = pubkey_hex.trim();

    if !trimmed.is_empty() {
        if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
            panic!(
                "TCI_TRUSTED_PUBKEY_HEX must be exactly 64 hexadecimal characters (32-byte Ed25519 public key)."
            );
        }
        if trimmed.bytes().all(|b| b == b'0') {
            panic!("TCI_TRUSTED_PUBKEY_HEX cannot be an all-zero Ed25519 public key.");
        }
    }

    let require_pinned = std::env::var("TCI_REQUIRE_PINNED_V3")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    if require_pinned && trimmed.is_empty() {
        panic!("TCI_REQUIRE_PINNED_V3=1 requires TCI_TRUSTED_PUBKEY_HEX to be set.");
    }
}
