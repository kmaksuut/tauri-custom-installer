use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use crate::models::AppManifest;
use crate::safe_fs::is_reparse_point;

/// 16-byte magic footer signature for single-file TCI SFX executables (V1 plaintext sections)
pub const TCI_FOOTER_MAGIC: [u8; 16] = *b"TCI_SFX_V1\0\x01\xfe\x20\x26\0";
/// 16-byte magic footer signature for single-file TCI SFX executables (V2 armored UI + manifest)
pub const TCI_FOOTER_MAGIC_V2: [u8; 16] = *b"TCI_SFX_V2\0\x02\xfe\x20\x26\0";
/// 16-byte magic footer signature for signed single-file TCI SFX executables (V3 Ed25519 + V3 armor)
pub const TCI_FOOTER_MAGIC_V3: [u8; 16] = *b"TCI_SFX_V3\0\x03\xfe\x20\x26\0";

pub const TCI_FOOTER_SIZE: usize = 136;
pub const TCI_FOOTER_SIZE_V3: usize = 360;

pub const MAX_UI_ARCHIVE_BYTES: u64 = 100 * 1024 * 1024;
pub const MAX_MANIFEST_BYTES: u64 = 10 * 1024 * 1024;

pub const ARMOR_SECTION_UI: u8 = 1;
pub const ARMOR_SECTION_MANIFEST: u8 = 2;

pub const SFX_V3_DOMAIN_SETUP: &[u8] = b"TCI_SFX_V3_SETUP";
pub const SFX_V3_DOMAIN_UNINSTALLER: &[u8] = b"TCI_SFX_V3_UNINST";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TciFooter {
    pub runtime_size: u64,
    pub ui_offset: u64,
    pub ui_size: u64,
    pub payload_offset: u64,
    pub payload_size: u64,
    pub manifest_offset: u64,
    pub manifest_size: u64,
    pub payload_sha256: [u8; 32],
    pub ui_sha256: [u8; 32],
    pub manifest_sha256: [u8; 32],
    pub runtime_sha256: [u8; 32],
    pub ed25519_pubkey: [u8; 32],
    pub setup_signature: [u8; 64],
    pub uninstaller_signature: [u8; 64],
    pub format_version: u8,
    pub is_v2_armored: bool,
}

impl Default for TciFooter {
    fn default() -> Self {
        Self {
            runtime_size: 0,
            ui_offset: 0,
            ui_size: 0,
            payload_offset: 0,
            payload_size: 0,
            manifest_offset: 0,
            manifest_size: 0,
            payload_sha256: [0u8; 32],
            ui_sha256: [0u8; 32],
            manifest_sha256: [0u8; 32],
            runtime_sha256: [0u8; 32],
            ed25519_pubkey: [0u8; 32],
            setup_signature: [0u8; 64],
            uninstaller_signature: [0u8; 64],
            format_version: 2,
            is_v2_armored: false,
        }
    }
}

impl TciFooter {
    pub fn to_bytes(&self) -> [u8; TCI_FOOTER_SIZE] {
        let mut buf = [0u8; TCI_FOOTER_SIZE];
        buf[0..8].copy_from_slice(&self.runtime_size.to_le_bytes());
        buf[8..16].copy_from_slice(&self.ui_offset.to_le_bytes());
        buf[16..24].copy_from_slice(&self.ui_size.to_le_bytes());
        buf[24..32].copy_from_slice(&self.payload_offset.to_le_bytes());
        buf[32..40].copy_from_slice(&self.payload_size.to_le_bytes());
        buf[40..48].copy_from_slice(&self.manifest_offset.to_le_bytes());
        buf[48..56].copy_from_slice(&self.manifest_size.to_le_bytes());
        buf[56..88].copy_from_slice(&self.payload_sha256);
        buf[88..120].copy_from_slice(&self.ui_sha256);
        let magic = if self.is_v2_armored {
            &TCI_FOOTER_MAGIC_V2
        } else {
            &TCI_FOOTER_MAGIC
        };
        buf[120..136].copy_from_slice(magic);
        buf
    }

    pub fn from_bytes(buf: &[u8]) -> Option<Self> {
        if buf.len() < TCI_FOOTER_SIZE {
            return None;
        }
        let slice = &buf[buf.len() - TCI_FOOTER_SIZE..];
        let magic = &slice[120..136];
        let is_v2_armored = if magic == TCI_FOOTER_MAGIC_V2 {
            true
        } else if magic == TCI_FOOTER_MAGIC {
            false
        } else {
            return None;
        };

        let runtime_size = u64::from_le_bytes(slice[0..8].try_into().ok()?);
        let ui_offset = u64::from_le_bytes(slice[8..16].try_into().ok()?);
        let ui_size = u64::from_le_bytes(slice[16..24].try_into().ok()?);
        let payload_offset = u64::from_le_bytes(slice[24..32].try_into().ok()?);
        let payload_size = u64::from_le_bytes(slice[32..40].try_into().ok()?);
        let manifest_offset = u64::from_le_bytes(slice[40..48].try_into().ok()?);
        let manifest_size = u64::from_le_bytes(slice[48..56].try_into().ok()?);
        let mut payload_sha256 = [0u8; 32];
        payload_sha256.copy_from_slice(&slice[56..88]);
        let mut ui_sha256 = [0u8; 32];
        ui_sha256.copy_from_slice(&slice[88..120]);

        Some(Self {
            runtime_size,
            ui_offset,
            ui_size,
            payload_offset,
            payload_size,
            manifest_offset,
            manifest_size,
            payload_sha256,
            ui_sha256,
            format_version: if is_v2_armored { 2 } else { 1 },
            is_v2_armored,
            ..Default::default()
        })
    }

    pub fn to_v3_bytes(&self) -> [u8; TCI_FOOTER_SIZE_V3] {
        let mut buf = [0u8; TCI_FOOTER_SIZE_V3];
        buf[0..8].copy_from_slice(&self.runtime_size.to_le_bytes());
        buf[8..16].copy_from_slice(&self.ui_offset.to_le_bytes());
        buf[16..24].copy_from_slice(&self.ui_size.to_le_bytes());
        buf[24..32].copy_from_slice(&self.payload_offset.to_le_bytes());
        buf[32..40].copy_from_slice(&self.payload_size.to_le_bytes());
        buf[40..48].copy_from_slice(&self.manifest_offset.to_le_bytes());
        buf[48..56].copy_from_slice(&self.manifest_size.to_le_bytes());
        buf[56..88].copy_from_slice(&self.payload_sha256);
        buf[88..120].copy_from_slice(&self.ui_sha256);
        buf[120..152].copy_from_slice(&self.manifest_sha256);
        buf[152..184].copy_from_slice(&self.runtime_sha256);
        buf[184..216].copy_from_slice(&self.ed25519_pubkey);
        buf[216..280].copy_from_slice(&self.setup_signature);
        buf[280..344].copy_from_slice(&self.uninstaller_signature);
        buf[344..360].copy_from_slice(&TCI_FOOTER_MAGIC_V3);
        buf
    }

    pub fn from_v3_bytes(buf: &[u8]) -> Option<Self> {
        if buf.len() < TCI_FOOTER_SIZE_V3 {
            return None;
        }
        let slice = &buf[buf.len() - TCI_FOOTER_SIZE_V3..];
        if slice[344..360] != TCI_FOOTER_MAGIC_V3 {
            return None;
        }

        let runtime_size = u64::from_le_bytes(slice[0..8].try_into().ok()?);
        let ui_offset = u64::from_le_bytes(slice[8..16].try_into().ok()?);
        let ui_size = u64::from_le_bytes(slice[16..24].try_into().ok()?);
        let payload_offset = u64::from_le_bytes(slice[24..32].try_into().ok()?);
        let payload_size = u64::from_le_bytes(slice[32..40].try_into().ok()?);
        let manifest_offset = u64::from_le_bytes(slice[40..48].try_into().ok()?);
        let manifest_size = u64::from_le_bytes(slice[48..56].try_into().ok()?);

        let mut payload_sha256 = [0u8; 32];
        payload_sha256.copy_from_slice(&slice[56..88]);
        let mut ui_sha256 = [0u8; 32];
        ui_sha256.copy_from_slice(&slice[88..120]);
        let mut manifest_sha256 = [0u8; 32];
        manifest_sha256.copy_from_slice(&slice[120..152]);
        let mut runtime_sha256 = [0u8; 32];
        runtime_sha256.copy_from_slice(&slice[152..184]);
        let mut ed25519_pubkey = [0u8; 32];
        ed25519_pubkey.copy_from_slice(&slice[184..216]);
        let mut setup_signature = [0u8; 64];
        setup_signature.copy_from_slice(&slice[216..280]);
        let mut uninstaller_signature = [0u8; 64];
        uninstaller_signature.copy_from_slice(&slice[280..344]);

        Some(Self {
            runtime_size,
            ui_offset,
            ui_size,
            payload_offset,
            payload_size,
            manifest_offset,
            manifest_size,
            payload_sha256,
            ui_sha256,
            manifest_sha256,
            runtime_sha256,
            ed25519_pubkey,
            setup_signature,
            uninstaller_signature,
            format_version: 3,
            is_v2_armored: true,
        })
    }
}

/// Symmetric SHA-256 CTR-mode stream cipher used to armor V2 `ui.zip` and `manifest.json` sections.
/// Keystream block `counter` is `SHA256("TCI_ARMOR_V2" || payload_sha256 || ui_sha256 || le_u64(runtime_size) || section_tag || le_u64(counter))`.
pub fn transform_armor_bytes(
    data: &mut [u8],
    payload_sha256: &[u8; 32],
    ui_sha256: &[u8; 32],
    runtime_size: u64,
    section_tag: u8,
) {
    let runtime_le = runtime_size.to_le_bytes();
    for (block_idx, chunk) in data.chunks_mut(32).enumerate() {
        let mut hasher = Sha256::new();
        hasher.update(b"TCI_ARMOR_V2");
        hasher.update(payload_sha256);
        hasher.update(ui_sha256);
        hasher.update(runtime_le);
        hasher.update([section_tag]);
        hasher.update((block_idx as u64).to_le_bytes());
        let keystream: [u8; 32] = hasher.finalize().into();
        for (byte, ks) in chunk.iter_mut().zip(keystream.iter()) {
            *byte ^= *ks;
        }
    }
}

/// Symmetric SHA-256 CTR-mode stream cipher for V3 armored sections.
/// Keyed on `manifest_sha256` + `ui_sha256` + `runtime_size` so stripped uninstallers do not need re-armoring.
pub fn transform_armor_v3_bytes(
    data: &mut [u8],
    manifest_sha256: &[u8; 32],
    ui_sha256: &[u8; 32],
    runtime_size: u64,
    section_tag: u8,
) {
    let runtime_le = runtime_size.to_le_bytes();
    for (block_idx, chunk) in data.chunks_mut(32).enumerate() {
        let mut hasher = Sha256::new();
        hasher.update(b"TCI_ARMOR_V3");
        hasher.update(manifest_sha256);
        hasher.update(ui_sha256);
        hasher.update(runtime_le);
        hasher.update([section_tag]);
        hasher.update((block_idx as u64).to_le_bytes());
        let keystream: [u8; 32] = hasher.finalize().into();
        for (byte, ks) in chunk.iter_mut().zip(keystream.iter()) {
            *byte ^= *ks;
        }
    }
}

/// Builds the canonical Ed25519 signing transcript for SFX V3 footers.
#[allow(clippy::too_many_arguments)]
pub fn build_v3_signing_message(
    domain: &[u8],
    runtime_size: u64,
    runtime_sha256: &[u8; 32],
    ui_offset: u64,
    ui_size: u64,
    ui_sha256: &[u8; 32],
    payload_offset: u64,
    payload_size: u64,
    payload_sha256: &[u8; 32],
    manifest_offset: u64,
    manifest_size: u64,
    manifest_sha256: &[u8; 32],
) -> Vec<u8> {
    let mut msg = Vec::with_capacity(domain.len() + 7 * 8 + 4 * 32);
    msg.extend_from_slice(domain);
    msg.extend_from_slice(&runtime_size.to_le_bytes());
    msg.extend_from_slice(runtime_sha256);
    msg.extend_from_slice(&ui_offset.to_le_bytes());
    msg.extend_from_slice(&ui_size.to_le_bytes());
    msg.extend_from_slice(ui_sha256);
    msg.extend_from_slice(&payload_offset.to_le_bytes());
    msg.extend_from_slice(&payload_size.to_le_bytes());
    msg.extend_from_slice(payload_sha256);
    msg.extend_from_slice(&manifest_offset.to_le_bytes());
    msg.extend_from_slice(&manifest_size.to_le_bytes());
    msg.extend_from_slice(manifest_sha256);
    msg
}

/// Returns a compile-time pinned Ed25519 public key if `TCI_TRUSTED_PUBKEY_HEX` was set at build time.
pub fn pinned_ed25519_pubkey() -> Option<[u8; 32]> {
    let hex_str = option_env!("TCI_TRUSTED_PUBKEY_HEX")?.trim();
    if hex_str.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&hex_str[i * 2..i * 2 + 2], 16).ok()?;
    }
    if out == [0u8; 32] {
        return None;
    }
    Some(out)
}

/// Validates strict canonical contiguous layout:
/// `[0..runtime_size][ui_offset..ui_end][payload_offset..payload_end][manifest_offset..footer_start]`
/// with checked arithmetic and zero overlaps or gaps.
pub fn validate_footer_bounds(footer: &TciFooter, footer_start: u64) -> bool {
    if footer.runtime_size == 0 || footer.runtime_size > footer_start {
        return false;
    }
    if footer.ui_size > MAX_UI_ARCHIVE_BYTES || footer.manifest_size > MAX_MANIFEST_BYTES {
        return false;
    }
    if footer.ui_offset != footer.runtime_size {
        return false;
    }
    let ui_end = match footer.ui_offset.checked_add(footer.ui_size) {
        Some(v) => v,
        None => return false,
    };
    if footer.payload_offset != ui_end {
        return false;
    }
    let payload_end = match footer.payload_offset.checked_add(footer.payload_size) {
        Some(v) => v,
        None => return false,
    };
    if footer.manifest_offset != payload_end {
        return false;
    }
    let manifest_end = match footer.manifest_offset.checked_add(footer.manifest_size) {
        Some(v) => v,
        None => return false,
    };
    manifest_end == footer_start
}

/// Computes streaming SHA-256 of the runtime stub `[0..runtime_size]` in `exe_path`.
pub fn compute_runtime_sha256(exe_path: &Path, runtime_size: u64) -> Result<[u8; 32], String> {
    let mut reader = SectionReader::open(exe_path, 0, runtime_size)
        .map_err(|e| format!("Failed opening runtime stub for verification: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut total: u64 = 0;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed reading runtime stub for verification: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    if total != runtime_size {
        return Err("CORRUPTED: Truncated runtime stub.".to_string());
    }
    Ok(hasher.finalize().into())
}

/// Returns whether this runtime requires a compile-time pinned Ed25519 publisher key
/// and rejects unsigned V1/V2 packages (`TCI_TRUSTED_PUBKEY_HEX` or `TCI_REQUIRE_PINNED_V3=1`).
pub fn require_pinned_v3() -> bool {
    pinned_ed25519_pubkey().is_some()
        || option_env!("TCI_REQUIRE_PINNED_V3")
            .map(|v| v.trim() == "1")
            .unwrap_or(false)
}

/// Enforces SFX footer policy: when `require_pinned` is true, only V3 signed footers are accepted.
pub fn enforce_footer_policy(footer: &TciFooter, require_pinned: bool) -> Result<(), String> {
    if require_pinned && footer.format_version != 3 {
        return Err(
            "SECURITY: Unsigned SFX V1/V2 package rejected because runtime requires pinned SFX V3."
                .to_string(),
        );
    }
    Ok(())
}

/// Cryptographically verifies an SFX V3 footer:
/// - Enforces optional/compile-time pinned Ed25519 public key
/// - Verifies runtime stub SHA-256
/// - Verifies strict Ed25519 signature over all offsets, sizes, and section digests
pub fn verify_v3_footer(
    exe_path: &Path,
    footer: &TciFooter,
    expected_pubkey: Option<&[u8; 32]>,
) -> Result<(), String> {
    if footer.format_version != 3 {
        return Err("SECURITY: Expected SFX V3 signed footer.".to_string());
    }
    if footer.ed25519_pubkey == [0u8; 32] {
        return Err("SECURITY: Missing Ed25519 public key in SFX V3 footer.".to_string());
    }

    let pinned = expected_pubkey.copied().or_else(pinned_ed25519_pubkey);
    if expected_pubkey.is_none() && require_pinned_v3() && pinned.is_none() {
        return Err(
            "SECURITY: Runtime requires a pinned Ed25519 public key, but TCI_TRUSTED_PUBKEY_HEX is missing or invalid."
                .to_string(),
        );
    }
    if let Some(pin) = pinned {
        if footer.ed25519_pubkey != pin {
            return Err(
                "SECURITY: SFX V3 signer public key does not match trusted runtime pin.".to_string(),
            );
        }
    }

    let actual_runtime_sha = compute_runtime_sha256(exe_path, footer.runtime_size)?;
    if actual_runtime_sha != footer.runtime_sha256 {
        return Err("SECURITY: Runtime stub SHA-256 mismatch in SFX V3 verification.".to_string());
    }

    let vk = VerifyingKey::from_bytes(&footer.ed25519_pubkey)
        .map_err(|e| format!("SECURITY: Invalid Ed25519 public key in SFX V3 footer: {}", e))?;

    let (domain, sig_bytes) = if footer.payload_size > 0 {
        (SFX_V3_DOMAIN_SETUP, &footer.setup_signature)
    } else if footer.uninstaller_signature != [0u8; 64] {
        (SFX_V3_DOMAIN_UNINSTALLER, &footer.uninstaller_signature)
    } else {
        (SFX_V3_DOMAIN_SETUP, &footer.setup_signature)
    };

    let msg = build_v3_signing_message(
        domain,
        footer.runtime_size,
        &footer.runtime_sha256,
        footer.ui_offset,
        footer.ui_size,
        &footer.ui_sha256,
        footer.payload_offset,
        footer.payload_size,
        &footer.payload_sha256,
        footer.manifest_offset,
        footer.manifest_size,
        &footer.manifest_sha256,
    );
    let sig = Signature::from_bytes(sig_bytes);
    vk.verify_strict(&msg, &sig)
        .map_err(|e| format!("SECURITY: SFX V3 Ed25519 signature verification failed: {}", e))?;

    Ok(())
}

/// Reads the `TciFooter` from an executable path.
/// Supports unsigned binaries (footer at EOF) and Authenticode-signed binaries
/// (trailing `WIN_CERTIFICATE` signature after the footer), across V3, V2, and V1 formats.
pub fn read_footer_from_path(exe_path: &Path) -> Option<TciFooter> {
    let mut file = File::open(exe_path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < TCI_FOOTER_SIZE as u64 {
        return None;
    }

    // 1. Fast path: check V3 (360 bytes) at exact EOF
    if file_len >= TCI_FOOTER_SIZE_V3 as u64 {
        let mut eof_v3 = [0u8; TCI_FOOTER_SIZE_V3];
        if file
            .seek(SeekFrom::End(-(TCI_FOOTER_SIZE_V3 as i64)))
            .is_ok()
            && file.read_exact(&mut eof_v3).is_ok()
        {
            if let Some(footer) = TciFooter::from_v3_bytes(&eof_v3) {
                let footer_start = file_len - TCI_FOOTER_SIZE_V3 as u64;
                if validate_footer_bounds(&footer, footer_start) {
                    return Some(footer);
                }
            }
        }
    }

    // 2. Fast path: check V1/V2 (136 bytes) at exact EOF
    let mut eof_buf = [0u8; TCI_FOOTER_SIZE];
    file.seek(SeekFrom::End(-(TCI_FOOTER_SIZE as i64))).ok()?;
    file.read_exact(&mut eof_buf).ok()?;
    if let Some(footer) = TciFooter::from_bytes(&eof_buf) {
        let footer_start = file_len - TCI_FOOTER_SIZE as u64;
        if validate_footer_bounds(&footer, footer_start) {
            return Some(footer);
        }
    }

    // 3. Authenticode-signed path: scan backwards up to 128 KB from EOF for V3, V2, or V1 magic
    let scan_window = file_len.min(131072) as usize;
    let window_start = file_len - scan_window as u64;
    let mut tail = vec![0u8; scan_window];
    file.seek(SeekFrom::Start(window_start)).ok()?;
    file.read_exact(&mut tail).ok()?;

    if scan_window >= TCI_FOOTER_SIZE {
        for end in (TCI_FOOTER_SIZE..=scan_window).rev() {
            let magic_slice = &tail[end - 16..end];
            if magic_slice == TCI_FOOTER_MAGIC_V3 && end >= TCI_FOOTER_SIZE_V3 {
                let candidate = &tail[end - TCI_FOOTER_SIZE_V3..end];
                if let Some(footer) = TciFooter::from_v3_bytes(candidate) {
                    let candidate_footer_start = window_start + (end - TCI_FOOTER_SIZE_V3) as u64;
                    if validate_footer_bounds(&footer, candidate_footer_start) {
                        return Some(footer);
                    }
                }
            } else if magic_slice == TCI_FOOTER_MAGIC_V2 || magic_slice == TCI_FOOTER_MAGIC {
                let candidate = &tail[end - TCI_FOOTER_SIZE..end];
                if let Some(footer) = TciFooter::from_bytes(candidate) {
                    let candidate_footer_start = window_start + (end - TCI_FOOTER_SIZE) as u64;
                    if validate_footer_bounds(&footer, candidate_footer_start) {
                        return Some(footer);
                    }
                }
            }
        }
    }

    None
}

pub fn read_footer_from_current_exe() -> Option<TciFooter> {
    let exe = std::env::current_exe().ok()?;
    read_footer_from_path(&exe)
}

/// Reads, verifies (Ed25519 for V3, and fail-closed if pinned key requires V3),
/// and decrypts the appended `AppManifest` from the given executable.
pub fn read_appended_manifest_checked(exe_path: &Path) -> Result<Option<AppManifest>, String> {
    let footer = match read_footer_from_path(exe_path) {
        Some(f) => f,
        None => return Ok(None),
    };

    enforce_footer_policy(&footer, require_pinned_v3())?;
    if footer.format_version == 3 {
        verify_v3_footer(exe_path, &footer, None)?;
    }

    if footer.manifest_size == 0 || footer.manifest_size > MAX_MANIFEST_BYTES {
        return Err("CORRUPTED: Appended manifest size is invalid.".to_string());
    }

    let mut file = File::open(exe_path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(footer.manifest_offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; footer.manifest_size as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;

    if footer.format_version == 3 {
        transform_armor_v3_bytes(
            &mut buf,
            &footer.manifest_sha256,
            &footer.ui_sha256,
            footer.runtime_size,
            ARMOR_SECTION_MANIFEST,
        );
        let actual_manifest_sha: [u8; 32] = Sha256::digest(&buf).into();
        if actual_manifest_sha != footer.manifest_sha256 {
            return Err("SECURITY: Manifest SHA-256 verification failed.".to_string());
        }
    } else if footer.is_v2_armored {
        transform_armor_bytes(
            &mut buf,
            &footer.payload_sha256,
            &footer.ui_sha256,
            footer.runtime_size,
            ARMOR_SECTION_MANIFEST,
        );
    }

    let manifest = serde_json::from_slice::<AppManifest>(&buf)
        .map_err(|e| format!("CORRUPTED: Invalid appended manifest JSON: {}", e))?;
    Ok(Some(manifest))
}

/// Reads and (if V2/V3 armored) decrypts the appended `AppManifest` from the given executable.
/// Fails closed if SFX V3 verification fails.
pub fn read_appended_manifest(exe_path: &Path) -> Option<AppManifest> {
    read_appended_manifest_checked(exe_path).ok().flatten()
}

/// Reads, verifies (Ed25519 for V3), and decrypts the appended `ui.zip` bytes,
/// verifying SHA-256 against the plaintext UI archive.
pub fn read_appended_ui_zip(exe_path: &Path) -> Result<Option<Vec<u8>>, String> {
    let footer = match read_footer_from_path(exe_path) {
        Some(f) if f.ui_size > 0 => f,
        _ => return Ok(None),
    };

    enforce_footer_policy(&footer, require_pinned_v3())?;
    if footer.format_version == 3 {
        verify_v3_footer(exe_path, &footer, None)?;
    }

    if footer.ui_size > MAX_UI_ARCHIVE_BYTES {
        return Err("CORRUPTED: Appended UI archive exceeds maximum allowed size.".to_string());
    }
    let mut file = File::open(exe_path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(footer.ui_offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; footer.ui_size as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;

    if footer.format_version == 3 {
        transform_armor_v3_bytes(
            &mut buf,
            &footer.manifest_sha256,
            &footer.ui_sha256,
            footer.runtime_size,
            ARMOR_SECTION_UI,
        );
    } else if footer.is_v2_armored {
        transform_armor_bytes(
            &mut buf,
            &footer.payload_sha256,
            &footer.ui_sha256,
            footer.runtime_size,
            ARMOR_SECTION_UI,
        );
    }

    if footer.format_version == 3 || footer.ui_sha256 != [0u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(&buf);
        let digest: [u8; 32] = hasher.finalize().into();
        if digest != footer.ui_sha256 {
            return Err("CORRUPTED: UI bundle SHA-256 verification failed.".to_string());
        }
    }

    Ok(Some(buf))
}

/// A zero-copy bounded `Read + Seek` window over a section of a file on disk.
/// Allows streaming multi-gigabyte payloads directly from the setup executable
/// with constant O(1) memory usage.
pub struct SectionReader {
    file: File,
    start: u64,
    len: u64,
    pos: u64,
}

impl SectionReader {
    pub fn open(path: &Path, start: u64, len: u64) -> io::Result<Self> {
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(start))?;
        Ok(Self {
            file,
            start,
            len,
            pos: 0,
        })
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

impl Read for SectionReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let remaining = self.len.saturating_sub(self.pos);
        if remaining == 0 {
            return Ok(0);
        }
        let max_read = (buf.len() as u64).min(remaining) as usize;
        let n = self.file.read(&mut buf[..max_read])?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for SectionReader {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let new_pos: i128 = match style {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::End(n) => self.len as i128 + n as i128,
            SeekFrom::Current(n) => self.pos as i128 + n as i128,
        };
        if new_pos < 0 || new_pos > self.len as i128 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Seek out of bounds of SectionReader",
            ));
        }
        self.pos = new_pos as u64;
        self.file.seek(SeekFrom::Start(self.start + self.pos))?;
        Ok(self.pos)
    }
}

/// Verifies the SHA-256 checksum of a `SectionReader` in streaming 64 KB chunks.
pub fn verify_section_sha256(reader: &mut SectionReader, expected: &[u8; 32]) -> Result<(), String> {
    if *expected == [0u8; 32] {
        return Ok(());
    }
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("Failed to seek payload for verification: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed reading payload for verification: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual: [u8; 32] = hasher.finalize().into();
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("Failed to rewind payload after verification: {}", e))?;

    if actual != *expected {
        return Err(
            "CORRUPTED: Installer payload integrity check (SHA-256) failed. Please re-download the installer."
                .to_string(),
        );
    }
    Ok(())
}

/// Writes `<install_dir>\uninstall.exe` WITHOUT copying the embedded payload.
/// - For SFX V3: verifies signature, copies `[runtime][ui][manifest]` verbatim (armored under `manifest_sha256`),
///   and emits a valid Ed25519-signed stripped V3 footer using `uninstaller_signature`.
/// - For SFX V2: re-armors UI & manifest sections cleanly under `payload_sha256 = [0u8; 32]`.
fn create_exclusive_temp_file(tmp_path: &Path) -> Result<File, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(tmp_path)
            .map_err(|e| format!("Failed creating temporary file {:?}: {}", tmp_path, e))
    }
    #[cfg(not(target_os = "windows"))]
    {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(tmp_path)
            .map_err(|e| format!("Failed creating temporary file {:?}: {}", tmp_path, e))
    }
}

pub fn write_stripped_uninstaller(current_exe: &Path, uninstaller_dest: &Path) -> Result<(), String> {
    if let Some(parent) = uninstaller_dest.parent() {
        if is_reparse_point(parent) {
            return Err(format!(
                "SECURITY: Refusing to write uninstaller inside reparse point {:?}.",
                parent
            ));
        }
    }
    if is_reparse_point(uninstaller_dest) {
        return Err(format!(
            "SECURITY: Refusing to overwrite reparse point uninstaller {:?}.",
            uninstaller_dest
        ));
    }

    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dest = uninstaller_dest.with_extension(format!("tmp.{}.{}", std::process::id(), nonce));

    if let Some(footer) = read_footer_from_path(current_exe) {
        if footer.runtime_size > 0 {
            enforce_footer_policy(&footer, require_pinned_v3())?;
            if footer.format_version == 3 {
                verify_v3_footer(current_exe, &footer, None)?;
            }

            let mut src = File::open(current_exe).map_err(|e| e.to_string())?;
            let write_res = (|| -> Result<(), String> {
                let mut out = create_exclusive_temp_file(&tmp_dest)?;

                // 1. Copy runtime stub
                let mut runtime_reader = SectionReader::open(current_exe, 0, footer.runtime_size)
                    .map_err(|e| e.to_string())?;
                io::copy(&mut runtime_reader, &mut out).map_err(|e| e.to_string())?;
                let mut offset = footer.runtime_size;

                let zero_payload_sha = [0u8; 32];

                // 2. Copy UI archive
                let ui_offset = offset;
                if footer.ui_size > 0 {
                    src.seek(SeekFrom::Start(footer.ui_offset))
                        .map_err(|e| e.to_string())?;
                    let mut ui_buf = vec![0u8; footer.ui_size as usize];
                    src.read_exact(&mut ui_buf).map_err(|e| e.to_string())?;
                    if footer.format_version == 2 && footer.is_v2_armored {
                        transform_armor_bytes(
                            &mut ui_buf,
                            &footer.payload_sha256,
                            &footer.ui_sha256,
                            footer.runtime_size,
                            ARMOR_SECTION_UI,
                        );
                        transform_armor_bytes(
                            &mut ui_buf,
                            &zero_payload_sha,
                            &footer.ui_sha256,
                            footer.runtime_size,
                            ARMOR_SECTION_UI,
                        );
                    }
                    out.write_all(&ui_buf).map_err(|e| e.to_string())?;
                    offset += footer.ui_size;
                }

                // 3. Omit payload (payload_size = 0)
                let payload_offset = offset;

                // 4. Copy manifest.json
                let manifest_offset = offset;
                if footer.manifest_size > 0 {
                    src.seek(SeekFrom::Start(footer.manifest_offset))
                        .map_err(|e| e.to_string())?;
                    let mut manifest_buf = vec![0u8; footer.manifest_size as usize];
                    src.read_exact(&mut manifest_buf).map_err(|e| e.to_string())?;
                    if footer.format_version == 2 && footer.is_v2_armored {
                        transform_armor_bytes(
                            &mut manifest_buf,
                            &footer.payload_sha256,
                            &footer.ui_sha256,
                            footer.runtime_size,
                            ARMOR_SECTION_MANIFEST,
                        );
                        transform_armor_bytes(
                            &mut manifest_buf,
                            &zero_payload_sha,
                            &footer.ui_sha256,
                            footer.runtime_size,
                            ARMOR_SECTION_MANIFEST,
                        );
                    }
                    out.write_all(&manifest_buf).map_err(|e| e.to_string())?;
                }

                // 5. Write updated footer with payload_size = 0
                if footer.format_version == 3 {
                    let new_footer = TciFooter {
                        runtime_size: footer.runtime_size,
                        ui_offset,
                        ui_size: footer.ui_size,
                        payload_offset,
                        payload_size: 0,
                        manifest_offset,
                        manifest_size: footer.manifest_size,
                        payload_sha256: zero_payload_sha,
                        ui_sha256: footer.ui_sha256,
                        manifest_sha256: footer.manifest_sha256,
                        runtime_sha256: footer.runtime_sha256,
                        ed25519_pubkey: footer.ed25519_pubkey,
                        setup_signature: footer.uninstaller_signature,
                        uninstaller_signature: footer.uninstaller_signature,
                        format_version: 3,
                        is_v2_armored: true,
                    };
                    out.write_all(&new_footer.to_v3_bytes())
                        .map_err(|e| e.to_string())?;
                } else {
                    let new_footer = TciFooter {
                        runtime_size: footer.runtime_size,
                        ui_offset,
                        ui_size: footer.ui_size,
                        payload_offset,
                        payload_size: 0,
                        manifest_offset,
                        manifest_size: footer.manifest_size,
                        payload_sha256: zero_payload_sha,
                        ui_sha256: footer.ui_sha256,
                        format_version: footer.format_version,
                        is_v2_armored: footer.is_v2_armored,
                        ..Default::default()
                    };
                    out.write_all(&new_footer.to_bytes())
                        .map_err(|e| e.to_string())?;
                }

                out.flush().map_err(|e| e.to_string())?;
                out.sync_all().map_err(|e| e.to_string())?;
                Ok(())
            })();

            if let Err(e) = write_res {
                let _ = fs::remove_file(&tmp_dest);
                return Err(e);
            }
            if uninstaller_dest.exists() {
                let _ = fs::remove_file(uninstaller_dest);
            }
            fs::rename(&tmp_dest, uninstaller_dest).map_err(|e| {
                let _ = fs::remove_file(&tmp_dest);
                format!("Failed moving uninstaller into place: {}", e)
            })?;
            return Ok(());
        }
    }

    if require_pinned_v3() {
        return Err(
            "SECURITY: Refusing to copy unverified runtime without SFX V3 footer because runtime requires pinned SFX V3."
                .to_string(),
        );
    }

    // Fallback when no footer is present (dev/debug mode only)
    let mut src = File::open(current_exe)
        .map_err(|e| format!("Failed opening current executable: {}", e))?;
    let mut out = create_exclusive_temp_file(&tmp_dest)?;
    if let Err(e) = io::copy(&mut src, &mut out)
        .and_then(|_| out.flush())
        .and_then(|_| out.sync_all())
    {
        drop(out);
        let _ = fs::remove_file(&tmp_dest);
        return Err(format!("Failed to write uninstaller executable: {}", e));
    }
    drop(out);
    if uninstaller_dest.exists() {
        let _ = fs::remove_file(uninstaller_dest);
    }
    fs::rename(&tmp_dest, uninstaller_dest).map_err(|e| {
        let _ = fs::remove_file(&tmp_dest);
        format!("Failed to write uninstaller executable: {}", e)
    })
}
