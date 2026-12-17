fn decode_hex_32(var_name: &str, hex_str: &str) -> Result<[u8; 32], String> {
    if hex_str.len() != 64 || !hex_str.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!(
            "{} must be exactly 64 hexadecimal characters (32 bytes).",
            var_name
        ));
    }
    if hex_str.bytes().all(|b| b == b'0') {
        return Err(format!("{} cannot be all zeros.", var_name));
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&hex_str[i * 2..i * 2 + 2], 16)
            .map_err(|e| format!("Invalid hex in {}: {}", var_name, e))?;
    }
    Ok(out)
}

fn main() {
    println!("cargo:rerun-if-env-changed=TCI_TRUSTED_PUBKEY_HEX");
    println!("cargo:rerun-if-env-changed=TCI_REQUIRE_PINNED_V3");
    println!("cargo:rerun-if-env-changed=TCI_TRUSTED_PQ_PUBKEY_SHA256");
    println!("cargo:rerun-if-env-changed=TCI_REQUIRE_HYBRID");
    println!("cargo:rerun-if-env-changed=PROFILE");

    let pubkey_hex = std::env::var("TCI_TRUSTED_PUBKEY_HEX").unwrap_or_default();
    let trimmed_ed = pubkey_hex.trim();

    let (has_ed_pubkey, ed_pubkey_bytes) = if !trimmed_ed.is_empty() {
        let bytes =
            decode_hex_32("TCI_TRUSTED_PUBKEY_HEX", trimmed_ed).unwrap_or_else(|msg| panic!("{msg}"));
        (true, bytes)
    } else {
        (false, [0u8; 32])
    };

    let pq_sha_hex = std::env::var("TCI_TRUSTED_PQ_PUBKEY_SHA256").unwrap_or_default();
    let trimmed_pq = pq_sha_hex.trim();

    let (has_pq_pin, pq_sha_bytes) = if !trimmed_pq.is_empty() {
        let bytes = decode_hex_32("TCI_TRUSTED_PQ_PUBKEY_SHA256", trimmed_pq)
            .unwrap_or_else(|msg| panic!("{msg}"));
        (true, bytes)
    } else {
        (false, [0u8; 32])
    };

    let is_release = std::env::var("PROFILE")
        .map(|p| p == "release")
        .unwrap_or(false);
    let require_pinned_env = std::env::var("TCI_REQUIRE_PINNED_V3")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    let require_hybrid_env = std::env::var("TCI_REQUIRE_HYBRID")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);

    if has_pq_pin && !has_ed_pubkey {
        panic!(
            "TCI_TRUSTED_PQ_PUBKEY_SHA256 requires TCI_TRUSTED_PUBKEY_HEX (hybrid Ed25519 + ML-DSA-65 pinning requires both classical and post-quantum pins)."
        );
    }
    if require_hybrid_env && (!has_ed_pubkey || !has_pq_pin) {
        panic!(
            "TCI_REQUIRE_HYBRID=1 requires both TCI_TRUSTED_PUBKEY_HEX and TCI_TRUSTED_PQ_PUBKEY_SHA256 to be set. Run `tci cert keygen --hybrid`."
        );
    }
    if (is_release || require_pinned_env) && !has_ed_pubkey {
        panic!(
            "Release builds and TCI_REQUIRE_PINNED_V3=1 require TCI_TRUSTED_PUBKEY_HEX (64-char Ed25519 public key hex). Run `tci cert keygen` and set TCI_TRUSTED_PUBKEY_HEX."
        );
    }

    let require_hybrid = require_hybrid_env || has_pq_pin;
    let require_pinned = is_release || require_pinned_env || has_ed_pubkey || require_hybrid;
    let flags: u8 = (if has_ed_pubkey { 0x01 } else { 0 })
        | (if require_pinned { 0x02 } else { 0 })
        | (if has_pq_pin { 0x04 } else { 0 })
        | (if require_hybrid { 0x08 } else { 0 });

    let mut record = [0u8; 97];
    record[0..16].copy_from_slice(b"TCI_RTPIN_V2\0\x02\xfe\x26");
    record[16] = flags;
    record[17..49].copy_from_slice(&ed_pubkey_bytes);
    record[49..81].copy_from_slice(&pq_sha_bytes);
    record[81..97].copy_from_slice(b"\x26\xfe\x02\0END_TCI_PIN2");

    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR must be set by Cargo");
    let dest = std::path::Path::new(&out_dir).join("tci_pin_record.rs");
    let mut formatted = String::from("#[used]\npub static TCI_RUNTIME_PIN_RECORD: [u8; 97] = [\n");
    for (idx, b) in record.iter().enumerate() {
        if idx % 16 == 0 {
            formatted.push_str("    ");
        }
        formatted.push_str(&format!("0x{:02x},", b));
        if idx % 16 == 15 || idx + 1 == record.len() {
            formatted.push('\n');
        } else {
            formatted.push(' ');
        }
    }
    formatted.push_str("];\n");
    std::fs::write(&dest, formatted)
        .unwrap_or_else(|e| panic!("Failed writing {:?}: {}", dest, e));
}
