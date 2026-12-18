use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use ed25519_dalek::{Signature, VerifyingKey};
use ml_dsa::{
    EncodedSignature, EncodedVerifyingKey, MlDsa65, Signature as MlDsaSignature,
    Verifier as MlDsaVerifier, VerifyingKey as MlDsaVerifyingKey,
};
use sha2::{Digest, Sha256};
use crate::models::AppManifest;
use crate::safe_fs::is_reparse_point;

/// 16-byte magic footer signature for single-file TCI SFX executables (V1 plaintext sections)
pub const TCI_FOOTER_MAGIC: [u8; 16] = *b"TCI_SFX_V1\0\x01\xfe\x20\x26\0";
/// 16-byte magic footer signature for single-file TCI SFX executables (V2 armored UI + manifest)
pub const TCI_FOOTER_MAGIC_V2: [u8; 16] = *b"TCI_SFX_V2\0\x02\xfe\x20\x26\0";
/// 16-byte magic footer signature for signed single-file TCI SFX executables (V3 Ed25519 + V3 armor)
pub const TCI_FOOTER_MAGIC_V3: [u8; 16] = *b"TCI_SFX_V3\0\x03\xfe\x20\x26\0";
/// 16-byte magic footer signature for hybrid post-quantum signed TCI SFX executables (V4 Ed25519 + ML-DSA-65)
pub const TCI_FOOTER_MAGIC_V4: [u8; 16] = *b"TCI_SFX_V4\0\x04\xfe\x20\x26\0";

pub const TCI_FOOTER_SIZE: usize = 136;
pub const TCI_FOOTER_SIZE_V3: usize = 360;
pub const TCI_FOOTER_SIZE_V4: usize = 216;
pub const TCI_RUNTIME_PIN_RECORD_SIZE: usize = 97;

pub const TCI_SIGBLOCK_MAGIC: [u8; 8] = *b"TCI_SIG4";
pub const MAX_SIGBLOCK_BYTES: u64 = 16 * 1024;
pub const SIG_ALG_ED25519: u8 = 1;
pub const SIG_ALG_ML_DSA_65: u8 = 2;

pub const ED25519_PUBKEY_BYTES: usize = 32;
pub const ED25519_SIG_BYTES: usize = 64;
pub const ML_DSA_65_PUBKEY_BYTES: usize = 1952;
pub const ML_DSA_65_SIG_BYTES: usize = 3309;

include!(concat!(env!("OUT_DIR"), "/tci_pin_record.rs"));

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuntimePinInfo {
    pub has_pin_marker: bool,
    pub is_pinned: bool,
    pub requires_pinned_v3: bool,
    pub pubkey: Option<[u8; 32]>,
    pub has_pq_pin: bool,
    pub requires_hybrid_v4: bool,
    pub pq_pubkey_sha256: Option<[u8; 32]>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct V4SigEntry {
    pub alg_id: u8,
    pub pubkey: Vec<u8>,
    pub setup_signature: Vec<u8>,
    pub uninstaller_signature: Vec<u8>,
}

pub const MAX_UI_ARCHIVE_BYTES: u64 = 100 * 1024 * 1024;
pub const MAX_MANIFEST_BYTES: u64 = 10 * 1024 * 1024;

pub const ARMOR_SECTION_UI: u8 = 1;
pub const ARMOR_SECTION_MANIFEST: u8 = 2;

pub const SFX_V3_DOMAIN_SETUP: &[u8] = b"TCI_SFX_V3_SETUP";
pub const SFX_V3_DOMAIN_UNINSTALLER: &[u8] = b"TCI_SFX_V3_UNINST";
pub const SFX_V4_DOMAIN_SETUP: &[u8] = b"TCI_SFX_V4_SETUP";
pub const SFX_V4_DOMAIN_UNINSTALLER: &[u8] = b"TCI_SFX_V4_UNINST";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TciFooter {
    pub runtime_size: u64,
    pub ui_offset: u64,
    pub ui_size: u64,
    pub payload_offset: u64,
    pub payload_size: u64,
    pub manifest_offset: u64,
    pub manifest_size: u64,
    pub sigblock_offset: u64,
    pub sigblock_size: u64,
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
            sigblock_offset: 0,
            sigblock_size: 0,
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
            sigblock_offset: 0,
            sigblock_size: 0,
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

    pub fn to_v4_bytes(&self) -> [u8; TCI_FOOTER_SIZE_V4] {
        let mut buf = [0u8; TCI_FOOTER_SIZE_V4];
        buf[0..8].copy_from_slice(&self.runtime_size.to_le_bytes());
        buf[8..16].copy_from_slice(&self.ui_offset.to_le_bytes());
        buf[16..24].copy_from_slice(&self.ui_size.to_le_bytes());
        buf[24..32].copy_from_slice(&self.payload_offset.to_le_bytes());
        buf[32..40].copy_from_slice(&self.payload_size.to_le_bytes());
        buf[40..48].copy_from_slice(&self.manifest_offset.to_le_bytes());
        buf[48..56].copy_from_slice(&self.manifest_size.to_le_bytes());
        buf[56..64].copy_from_slice(&self.sigblock_offset.to_le_bytes());
        buf[64..72].copy_from_slice(&self.sigblock_size.to_le_bytes());
        buf[72..104].copy_from_slice(&self.payload_sha256);
        buf[104..136].copy_from_slice(&self.ui_sha256);
        buf[136..168].copy_from_slice(&self.manifest_sha256);
        buf[168..200].copy_from_slice(&self.runtime_sha256);
        buf[200..216].copy_from_slice(&TCI_FOOTER_MAGIC_V4);
        buf
    }

    pub fn from_v4_bytes(buf: &[u8]) -> Option<Self> {
        if buf.len() < TCI_FOOTER_SIZE_V4 {
            return None;
        }
        let slice = &buf[buf.len() - TCI_FOOTER_SIZE_V4..];
        if slice[200..216] != TCI_FOOTER_MAGIC_V4 {
            return None;
        }

        let runtime_size = u64::from_le_bytes(slice[0..8].try_into().ok()?);
        let ui_offset = u64::from_le_bytes(slice[8..16].try_into().ok()?);
        let ui_size = u64::from_le_bytes(slice[16..24].try_into().ok()?);
        let payload_offset = u64::from_le_bytes(slice[24..32].try_into().ok()?);
        let payload_size = u64::from_le_bytes(slice[32..40].try_into().ok()?);
        let manifest_offset = u64::from_le_bytes(slice[40..48].try_into().ok()?);
        let manifest_size = u64::from_le_bytes(slice[48..56].try_into().ok()?);
        let sigblock_offset = u64::from_le_bytes(slice[56..64].try_into().ok()?);
        let sigblock_size = u64::from_le_bytes(slice[64..72].try_into().ok()?);

        let mut payload_sha256 = [0u8; 32];
        payload_sha256.copy_from_slice(&slice[72..104]);
        let mut ui_sha256 = [0u8; 32];
        ui_sha256.copy_from_slice(&slice[104..136]);
        let mut manifest_sha256 = [0u8; 32];
        manifest_sha256.copy_from_slice(&slice[136..168]);
        let mut runtime_sha256 = [0u8; 32];
        runtime_sha256.copy_from_slice(&slice[168..200]);

        Some(Self {
            runtime_size,
            ui_offset,
            ui_size,
            payload_offset,
            payload_size,
            manifest_offset,
            manifest_size,
            sigblock_offset,
            sigblock_size,
            payload_sha256,
            ui_sha256,
            manifest_sha256,
            runtime_sha256,
            format_version: 4,
            is_v2_armored: true,
            ..Default::default()
        })
    }
}

/// Symmetric SHA-256 CTR-mode obfuscation/armoring used for V2 `ui.zip` and `manifest.json` sections.
/// Note: Because the keystream is derived from public footer/section metadata, this provides obfuscation/armoring only, NOT confidentiality encryption.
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

/// Symmetric SHA-256 CTR-mode obfuscation/armoring for V3/V4 sections (not confidentiality encryption).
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

/// Encodes a canonical SFX V4 hybrid TLV signature block (`[TCI_SIG4][u16 count][entries...]`).
pub fn encode_v4_sigblock(entries: &[V4SigEntry]) -> Result<Vec<u8>, String> {
    if entries.len() != 2 {
        return Err("SFX V4 hybrid sigblock requires exactly 2 algorithm entries (Ed25519 + ML-DSA-65).".to_string());
    }
    let mut buf = Vec::with_capacity(8768);
    buf.extend_from_slice(&TCI_SIGBLOCK_MAGIC);
    buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());

    let mut prev_alg = 0u8;
    for entry in entries {
        if entry.alg_id <= prev_alg {
            return Err("SFX V4 sigblock entries must be in strictly ascending alg_id order.".to_string());
        }
        prev_alg = entry.alg_id;
        let (exp_pk, exp_sig) = match entry.alg_id {
            SIG_ALG_ED25519 => (ED25519_PUBKEY_BYTES, ED25519_SIG_BYTES),
            SIG_ALG_ML_DSA_65 => (ML_DSA_65_PUBKEY_BYTES, ML_DSA_65_SIG_BYTES),
            other => return Err(format!("Unsupported SFX V4 signature algorithm id {}.", other)),
        };
        if entry.pubkey.len() != exp_pk
            || entry.setup_signature.len() != exp_sig
            || entry.uninstaller_signature.len() != exp_sig
        {
            return Err(format!(
                "Invalid key or signature length for SFX V4 algorithm {}.",
                entry.alg_id
            ));
        }

        buf.push(entry.alg_id);
        buf.extend_from_slice(&(entry.pubkey.len() as u16).to_le_bytes());
        buf.extend_from_slice(&(entry.setup_signature.len() as u16).to_le_bytes());
        buf.extend_from_slice(&(entry.uninstaller_signature.len() as u16).to_le_bytes());
        buf.extend_from_slice(&entry.pubkey);
        buf.extend_from_slice(&entry.setup_signature);
        buf.extend_from_slice(&entry.uninstaller_signature);
    }

    if buf.len() as u64 > MAX_SIGBLOCK_BYTES {
        return Err("SFX V4 sigblock exceeds maximum 16 KB bound.".to_string());
    }
    Ok(buf)
}

/// Strictly parses and bounds-checks an SFX V4 TLV signature block (`<= 16 KB`).
/// Requires both `SIG_ALG_ED25519 (1)` and `SIG_ALG_ML_DSA_65 (2)` in canonical ascending order with zero trailing bytes.
pub fn parse_v4_sigblock(buf: &[u8]) -> Result<Vec<V4SigEntry>, String> {
    if buf.len() < 10 || buf.len() as u64 > MAX_SIGBLOCK_BYTES {
        return Err("SECURITY: SFX V4 sigblock size is out of allowed bounds.".to_string());
    }
    if buf[0..8] != TCI_SIGBLOCK_MAGIC {
        return Err("SECURITY: Invalid SFX V4 sigblock magic header.".to_string());
    }
    let count_bytes: [u8; 2] = buf[8..10]
        .try_into()
        .map_err(|_| "SECURITY: Corrupted SFX V4 sigblock count.".to_string())?;
    let entry_count = u16::from_le_bytes(count_bytes) as usize;
    if entry_count != 2 {
        return Err(format!(
            "SECURITY: SFX V4 hybrid sigblock requires exactly 2 entries (Ed25519 + ML-DSA-65), found {}.",
            entry_count
        ));
    }

    let mut cursor = 10usize;
    let mut prev_alg = 0u8;
    let mut entries = Vec::with_capacity(entry_count);

    for _ in 0..entry_count {
        let header_end = cursor
            .checked_add(7)
            .ok_or_else(|| "SECURITY: Overflow parsing SFX V4 sigblock entry header.".to_string())?;
        if header_end > buf.len() {
            return Err("SECURITY: Truncated SFX V4 sigblock entry header.".to_string());
        }

        let alg_id = buf[cursor];
        if alg_id <= prev_alg {
            return Err(
                "SECURITY: Non-canonical or duplicate algorithm ID in SFX V4 sigblock.".to_string(),
            );
        }
        prev_alg = alg_id;

        let pk_len_arr: [u8; 2] = buf[cursor + 1..cursor + 3]
            .try_into()
            .map_err(|_| "SECURITY: Invalid pubkey_len slice.".to_string())?;
        let setup_len_arr: [u8; 2] = buf[cursor + 3..cursor + 5]
            .try_into()
            .map_err(|_| "SECURITY: Invalid setup_sig_len slice.".to_string())?;
        let uninst_len_arr: [u8; 2] = buf[cursor + 5..cursor + 7]
            .try_into()
            .map_err(|_| "SECURITY: Invalid uninst_sig_len slice.".to_string())?;

        let pk_len = u16::from_le_bytes(pk_len_arr) as usize;
        let setup_len = u16::from_le_bytes(setup_len_arr) as usize;
        let uninst_len = u16::from_le_bytes(uninst_len_arr) as usize;

        let (expected_pk, expected_sig) = match alg_id {
            SIG_ALG_ED25519 => (ED25519_PUBKEY_BYTES, ED25519_SIG_BYTES),
            SIG_ALG_ML_DSA_65 => (ML_DSA_65_PUBKEY_BYTES, ML_DSA_65_SIG_BYTES),
            other => {
                return Err(format!(
                    "SECURITY: Unknown algorithm ID {} in SFX V4 sigblock.",
                    other
                ))
            }
        };
        if pk_len != expected_pk || setup_len != expected_sig || uninst_len != expected_sig {
            return Err(format!(
                "SECURITY: Invalid key/signature byte lengths for algorithm {} in SFX V4 sigblock.",
                alg_id
            ));
        }

        cursor = header_end;
        let body_len = pk_len
            .checked_add(setup_len)
            .and_then(|v| v.checked_add(uninst_len))
            .ok_or_else(|| "SECURITY: Overflow in SFX V4 sigblock body length.".to_string())?;
        let body_end = cursor
            .checked_add(body_len)
            .ok_or_else(|| "SECURITY: Overflow advancing SFX V4 sigblock cursor.".to_string())?;
        if body_end > buf.len() {
            return Err("SECURITY: Truncated SFX V4 sigblock entry payload.".to_string());
        }

        let pubkey = buf[cursor..cursor + pk_len].to_vec();
        let setup_signature = buf[cursor + pk_len..cursor + pk_len + setup_len].to_vec();
        let uninstaller_signature =
            buf[cursor + pk_len + setup_len..body_end].to_vec();
        cursor = body_end;

        entries.push(V4SigEntry {
            alg_id,
            pubkey,
            setup_signature,
            uninstaller_signature,
        });
    }

    if cursor != buf.len() {
        return Err("SECURITY: Trailing unparsed bytes in SFX V4 sigblock.".to_string());
    }
    if entries[0].alg_id != SIG_ALG_ED25519 || entries[1].alg_id != SIG_ALG_ML_DSA_65 {
        return Err(
            "SECURITY: SFX V4 sigblock is missing required hybrid Ed25519 + ML-DSA-65 entries."
                .to_string(),
        );
    }

    Ok(entries)
}

/// Builds the canonical hybrid signing transcript for SFX V4 footers, binding domain,
/// all section offsets/sizes, all 4 SHA-256 digests, and all `(alg_id, pubkey)` pairs.
#[allow(clippy::too_many_arguments)]
pub fn build_v4_signing_message(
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
    sigblock_offset: u64,
    sigblock_size: u64,
    pubkeys: &[(u8, &[u8])],
) -> Vec<u8> {
    let pk_total: usize = pubkeys.iter().map(|(_, pk)| 3 + pk.len()).sum();
    let mut msg = Vec::with_capacity(domain.len() + 9 * 8 + 4 * 32 + 2 + pk_total);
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
    msg.extend_from_slice(&sigblock_offset.to_le_bytes());
    msg.extend_from_slice(&sigblock_size.to_le_bytes());
    msg.extend_from_slice(&(pubkeys.len() as u16).to_le_bytes());
    for (alg_id, pk) in pubkeys {
        msg.push(*alg_id);
        msg.extend_from_slice(&(pk.len() as u16).to_le_bytes());
        msg.extend_from_slice(pk);
    }
    msg
}

/// Returns a compile-time pinned Ed25519 public key if `TCI_TRUSTED_PUBKEY_HEX` was set at build time.
pub fn pinned_ed25519_pubkey() -> Option<[u8; 32]> {
    let record = std::hint::black_box(&TCI_RUNTIME_PIN_RECORD);
    if (record[16] & 0x01) == 0 {
        return None;
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&record[17..49]);
    if out == [0u8; 32] {
        return None;
    }
    Some(out)
}

/// Returns a compile-time pinned SHA-256 digest of the ML-DSA-65 public key if `TCI_TRUSTED_PQ_PUBKEY_SHA256` was set.
pub fn pinned_pq_pubkey_sha256() -> Option<[u8; 32]> {
    let record = std::hint::black_box(&TCI_RUNTIME_PIN_RECORD);
    if (record[16] & 0x04) == 0 {
        return None;
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&record[49..81]);
    if out == [0u8; 32] {
        return None;
    }
    Some(out)
}

/// Returns whether this runtime requires hybrid post-quantum SFX V4 (rejecting V1/V2/V3 downgrades).
pub fn require_hybrid_v4() -> bool {
    let record = std::hint::black_box(&TCI_RUNTIME_PIN_RECORD);
    (record[16] & 0x08) != 0 || pinned_pq_pubkey_sha256().is_some()
}

/// Inspects a compiled runtime binary's embedded 97-byte `TCI_RUNTIME_PIN_RECORD` (V2) or legacy 65-byte (V1).
/// Prefix/suffix markers are assembled dynamically so scanning code does not embed duplicate markers.
pub fn inspect_runtime_pin_bytes(bytes: &[u8]) -> Result<RuntimePinInfo, String> {
    let mut prefix_v2 = [0u8; 16];
    prefix_v2[0..8].copy_from_slice(b"TCI_RTPI");
    prefix_v2[8..16].copy_from_slice(b"N_V2\0\x02\xfe\x26");

    let mut suffix_v2 = [0u8; 16];
    suffix_v2[0..8].copy_from_slice(b"\x26\xfe\x02\0END_");
    suffix_v2[8..16].copy_from_slice(b"TCI_PIN2");

    let mut matched: Option<(u8, [u8; 32], [u8; 32])> = None;

    if bytes.len() >= TCI_RUNTIME_PIN_RECORD_SIZE {
        let limit = bytes.len() - TCI_RUNTIME_PIN_RECORD_SIZE;
        for i in 0..=limit {
            let win = &bytes[i..i + TCI_RUNTIME_PIN_RECORD_SIZE];
            if win[0..16] == prefix_v2 && win[81..97] == suffix_v2 {
                let flags = win[16];
                let mut ed_key = [0u8; 32];
                ed_key.copy_from_slice(&win[17..49]);
                let mut pq_sha = [0u8; 32];
                pq_sha.copy_from_slice(&win[49..81]);
                if let Some((prev_flags, prev_ed, prev_pq)) = matched {
                    if prev_flags != flags || prev_ed != ed_key || prev_pq != pq_sha {
                        return Err(
                            "SECURITY: Runtime binary contains conflicting pin records.".to_string(),
                        );
                    }
                } else {
                    matched = Some((flags, ed_key, pq_sha));
                }
            }
        }
    }

    match matched {
        Some((flags, ed_key, pq_sha)) => {
            let is_pinned = (flags & 0x01) != 0 && ed_key != [0u8; 32];
            let requires_pinned_v3 = (flags & 0x02) != 0;
            let has_pq_pin = (flags & 0x04) != 0 && pq_sha != [0u8; 32];
            let requires_hybrid_v4 = (flags & 0x08) != 0;
            Ok(RuntimePinInfo {
                has_pin_marker: true,
                is_pinned,
                requires_pinned_v3,
                pubkey: if is_pinned { Some(ed_key) } else { None },
                has_pq_pin,
                requires_hybrid_v4,
                pq_pubkey_sha256: if has_pq_pin { Some(pq_sha) } else { None },
            })
        }
        None => Ok(RuntimePinInfo {
            has_pin_marker: false,
            is_pinned: false,
            requires_pinned_v3: false,
            pubkey: None,
            has_pq_pin: false,
            requires_hybrid_v4: false,
            pq_pubkey_sha256: None,
        }),
    }
}

/// Validates strict canonical contiguous layout:
/// - V1/V2/V3: `[0..runtime_size][ui][payload][manifest..footer_start]`
/// - V4: `[0..runtime_size][ui][payload][manifest][sigblock..footer_start]` (`0 < sigblock_size <= 16 KB`)
///
/// Validates checked arithmetic with zero overlaps or gaps.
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
    let Some(ui_end) = footer.ui_offset.checked_add(footer.ui_size) else {
        return false;
    };
    if footer.payload_offset != ui_end {
        return false;
    }
    let Some(payload_end) = footer.payload_offset.checked_add(footer.payload_size) else {
        return false;
    };
    if footer.manifest_offset != payload_end {
        return false;
    }
    let Some(manifest_end) = footer.manifest_offset.checked_add(footer.manifest_size) else {
        return false;
    };

    if footer.format_version == 4 {
        if footer.sigblock_size == 0 || footer.sigblock_size > MAX_SIGBLOCK_BYTES {
            return false;
        }
        if footer.sigblock_offset != manifest_end {
            return false;
        }
        let Some(sigblock_end) = footer.sigblock_offset.checked_add(footer.sigblock_size) else {
            return false;
        };
        sigblock_end == footer_start
    } else {
        manifest_end == footer_start
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeAuthenticodeLayout {
    pub checksum_offset: u64,
    pub security_dir_offset: u64,
    pub cert_table_offset: u32,
    pub cert_table_size: u32,
}

/// Parses PE OptionalHeader `CheckSum` and `IMAGE_DIRECTORY_ENTRY_SECURITY` offsets within `runtime_size`.
/// Returns `None` for non-PE synthetic buffers.
pub fn parse_pe_authenticode_layout(header: &[u8], runtime_size: u64) -> Option<PeAuthenticodeLayout> {
    if header.len() < 64 || &header[0..2] != b"MZ" {
        return None;
    }
    let e_lfanew = u32::from_le_bytes(header.get(60..64)?.try_into().ok()?) as u64;
    let pe_sig_end = e_lfanew.checked_add(4)?;
    if pe_sig_end as usize > header.len() {
        return None;
    }
    let pe_start = e_lfanew as usize;
    if header.get(pe_start..pe_start + 4)? != b"PE\0\0" {
        return None;
    }

    let coff_start = pe_start.checked_add(4)?;
    let size_of_optional_header =
        u16::from_le_bytes(header.get(coff_start + 16..coff_start + 18)?.try_into().ok()?) as u64;
    let opt_offset = (coff_start as u64).checked_add(20)?;
    let opt_start = opt_offset as usize;
    let magic = u16::from_le_bytes(header.get(opt_start..opt_start + 2)?.try_into().ok()?);

    let (num_rva_rel, sec_dir_rel): (u64, u64) = match magic {
        0x010B => (92, 128),  // PE32
        0x020B => (108, 144), // PE32+
        _ => return None,
    };

    if size_of_optional_header < sec_dir_rel + 8 {
        return None;
    }
    let checksum_offset = opt_offset.checked_add(64)?;
    let num_rva_offset = opt_offset.checked_add(num_rva_rel)?;
    let security_dir_offset = opt_offset.checked_add(sec_dir_rel)?;
    let sec_end = security_dir_offset.checked_add(8)?;
    if sec_end > runtime_size || sec_end as usize > header.len() {
        return None;
    }

    let num_rva = u32::from_le_bytes(
        header
            .get(num_rva_offset as usize..num_rva_offset as usize + 4)?
            .try_into()
            .ok()?,
    );
    if num_rva <= 4 {
        return None;
    }

    let sec_idx = security_dir_offset as usize;
    let cert_table_offset = u32::from_le_bytes(header.get(sec_idx..sec_idx + 4)?.try_into().ok()?);
    let cert_table_size =
        u32::from_le_bytes(header.get(sec_idx + 4..sec_idx + 8)?.try_into().ok()?);

    Some(PeAuthenticodeLayout {
        checksum_offset,
        security_dir_offset,
        cert_table_offset,
        cert_table_size,
    })
}

#[inline]
fn zero_range_in_chunk(
    chunk: &mut [u8],
    chunk_start: u64,
    range_start: u64,
    range_len: u64,
) {
    let chunk_end = chunk_start.saturating_add(chunk.len() as u64);
    let range_end = range_start.saturating_add(range_len);
    let ov_start = chunk_start.max(range_start);
    let ov_end = chunk_end.min(range_end);
    if ov_start < ov_end {
        let lo = (ov_start - chunk_start) as usize;
        let hi = (ov_end - chunk_start) as usize;
        chunk[lo..hi].fill(0);
    }
}

/// Computes streaming SHA-256 of the runtime stub `[0..runtime_size]` in `exe_path`,
/// canonicalizing PE Authenticode fields (`CheckSum` and `DataDirectory[4]`) to zero
/// so post-build Authenticode signing never invalidates `runtime_sha256`.
pub fn compute_runtime_sha256(exe_path: &Path, runtime_size: u64) -> Result<[u8; 32], String> {
    let header_len = runtime_size.min(4096) as usize;
    let mut header_buf = vec![0u8; header_len];
    {
        let mut hdr_reader = SectionReader::open(exe_path, 0, header_len as u64)
            .map_err(|e| format!("Failed opening runtime stub header for verification: {}", e))?;
        hdr_reader
            .read_exact(&mut header_buf)
            .map_err(|e| format!("Failed reading runtime stub header for verification: {}", e))?;
    }
    let pe_layout = parse_pe_authenticode_layout(&header_buf, runtime_size);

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
        if let Some(layout) = pe_layout {
            zero_range_in_chunk(&mut buf[..n], total, layout.checksum_offset, 4);
            zero_range_in_chunk(&mut buf[..n], total, layout.security_dir_offset, 8);
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    if total != runtime_size {
        return Err("CORRUPTED: Truncated runtime stub.".to_string());
    }
    Ok(hasher.finalize().into())
}

/// Validates that any trailing bytes after `footer_end` in a PE executable strictly match
/// the PE `IMAGE_DIRECTORY_ENTRY_SECURITY` (`WIN_CERTIFICATE`) table with zero slack-space smuggling.
pub fn verify_pe_trailer_integrity(
    exe_path: &Path,
    runtime_size: u64,
    footer_end: u64,
) -> Result<(), String> {
    let mut file = File::open(exe_path)
        .map_err(|e| format!("Failed opening SFX executable for trailer verification: {}", e))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("Failed reading SFX executable metadata: {}", e))?
        .len();
    if file_len < footer_end {
        return Err("SECURITY: Truncated SFX executable.".to_string());
    }

    let header_len = runtime_size.min(4096) as usize;
    let mut header_buf = vec![0u8; header_len];
    file.read_exact(&mut header_buf)
        .map_err(|e| format!("Failed reading runtime stub header for trailer verification: {}", e))?;

    let Some(layout) = parse_pe_authenticode_layout(&header_buf, runtime_size) else {
        return Ok(());
    };

    if file_len == footer_end {
        if layout.cert_table_offset != 0 || layout.cert_table_size != 0 {
            return Err("SECURITY: PE security directory points past EOF.".to_string());
        }
        return Ok(());
    }

    if layout.cert_table_offset == 0 || layout.cert_table_size < 8 {
        return Err(
            "SECURITY: Trailing bytes present after SFX footer without valid PE security directory."
                .to_string(),
        );
    }

    let cert_off = layout.cert_table_offset as u64;
    let cert_size = layout.cert_table_size as u64;
    if cert_off < footer_end || cert_off > footer_end.saturating_add(7) {
        return Err(
            "SECURITY: PE security directory offset does not align with SFX footer boundary."
                .to_string(),
        );
    }

    let pad_len = (cert_off - footer_end) as usize;
    if pad_len > 0 {
        file.seek(SeekFrom::Start(footer_end))
            .map_err(|e| format!("Failed seeking SFX trailer padding: {}", e))?;
        let mut pad = vec![0u8; pad_len];
        file.read_exact(&mut pad)
            .map_err(|e| format!("Failed reading SFX trailer padding: {}", e))?;
        if pad.iter().any(|&b| b != 0) {
            return Err(
                "SECURITY: Non-zero padding bytes detected between SFX footer and Authenticode table."
                    .to_string(),
            );
        }
    }

    if cert_off.checked_add(cert_size) != Some(file_len) {
        return Err(
            "SECURITY: Trailing slack bytes detected beyond PE WIN_CERTIFICATE table."
                .to_string(),
        );
    }

    file.seek(SeekFrom::Start(cert_off))
        .map_err(|e| format!("Failed seeking WIN_CERTIFICATE header: {}", e))?;
    let mut dw_len_buf = [0u8; 4];
    file.read_exact(&mut dw_len_buf)
        .map_err(|e| format!("Failed reading WIN_CERTIFICATE dwLength: {}", e))?;
    let dw_len = u32::from_le_bytes(dw_len_buf);
    if dw_len < 8 || dw_len > layout.cert_table_size {
        return Err("SECURITY: Malformed WIN_CERTIFICATE dwLength.".to_string());
    }

    Ok(())
}

/// Returns whether this runtime requires a compile-time pinned Ed25519 publisher key
/// and rejects unsigned V1/V2 packages. Always true in release builds.
pub fn require_pinned_v3() -> bool {
    let record = std::hint::black_box(&TCI_RUNTIME_PIN_RECORD);
    !cfg!(debug_assertions)
        || (record[16] & 0x02) != 0
        || pinned_ed25519_pubkey().is_some()
        || require_hybrid_v4()
}

/// Enforces SFX footer policy including hybrid V4 downgrade protection:
/// - Unsigned V1/V2 packages are unconditionally rejected.
/// - When `require_hybrid` is true, classical-only V3 packages are also rejected (only V4 Hybrid allowed).
pub fn enforce_footer_policy_with_hybrid(
    footer: &TciFooter,
    require_pinned: bool,
    require_hybrid: bool,
) -> Result<(), String> {
    let _ = require_pinned;
    if footer.format_version != 3 && footer.format_version != 4 {
        return Err(
            "SECURITY: Unsigned SFX V1/V2 package rejected; only signed SFX V3/V4 packages are allowed."
                .to_string(),
        );
    }
    if require_hybrid && footer.format_version != 4 {
        return Err(
            "SECURITY: Classical-only SFX V3 package rejected because runtime requires hybrid post-quantum SFX V4 (Ed25519 + ML-DSA-65)."
                .to_string(),
        );
    }
    Ok(())
}

/// Enforces SFX footer policy against the runtime's compiled policy (`require_hybrid_v4()`).
pub fn enforce_footer_policy(footer: &TciFooter, require_pinned: bool) -> Result<(), String> {
    enforce_footer_policy_with_hybrid(footer, require_pinned, require_hybrid_v4())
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

    let footer_end = footer
        .manifest_offset
        .checked_add(footer.manifest_size)
        .and_then(|v| v.checked_add(TCI_FOOTER_SIZE_V3 as u64))
        .ok_or_else(|| "SECURITY: Overflow computing SFX V3 footer end.".to_string())?;
    verify_pe_trailer_integrity(exe_path, footer.runtime_size, footer_end)?;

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

/// Cryptographically verifies a hybrid post-quantum SFX V4 footer (`Ed25519 AND ML-DSA-65`):
/// - Bounds-checks and parses the TLV `sigblock` (`<= 16 KB`)
/// - Enforces Ed25519 public key pin AND ML-DSA-65 public key SHA-256 pin
/// - Verifies runtime stub SHA-256
/// - Requires BOTH Ed25519 (`verify_strict`) AND FIPS 204 ML-DSA-65 (`verify`) over the same canonical V4 transcript
pub fn verify_v4_footer(
    exe_path: &Path,
    footer: &TciFooter,
    expected_ed25519_pubkey: Option<&[u8; 32]>,
    expected_pq_pubkey_sha256: Option<&[u8; 32]>,
) -> Result<(), String> {
    if footer.format_version != 4 {
        return Err("SECURITY: Expected SFX V4 hybrid signed footer.".to_string());
    }
    if footer.sigblock_size == 0 || footer.sigblock_size > MAX_SIGBLOCK_BYTES {
        return Err("SECURITY: Invalid SFX V4 sigblock size.".to_string());
    }

    let mut file = File::open(exe_path)
        .map_err(|e| format!("Failed opening SFX V4 executable for verification: {}", e))?;
    file.seek(SeekFrom::Start(footer.sigblock_offset))
        .map_err(|e| format!("Failed seeking SFX V4 sigblock: {}", e))?;
    let mut sigblock_buf = vec![0u8; footer.sigblock_size as usize];
    file.read_exact(&mut sigblock_buf)
        .map_err(|e| format!("Failed reading SFX V4 sigblock: {}", e))?;

    let entries = parse_v4_sigblock(&sigblock_buf)?;
    let ed_entry = &entries[0];
    let pq_entry = &entries[1];

    let ed_pk: [u8; 32] = ed_entry
        .pubkey
        .as_slice()
        .try_into()
        .map_err(|_| "SECURITY: Invalid Ed25519 pubkey size in SFX V4 sigblock.".to_string())?;
    if ed_pk == [0u8; 32] {
        return Err("SECURITY: All-zero Ed25519 public key in SFX V4 sigblock.".to_string());
    }

    let actual_pq_sha: [u8; 32] = Sha256::digest(&pq_entry.pubkey).into();
    if pq_entry.pubkey.iter().all(|&b| b == 0) {
        return Err("SECURITY: All-zero ML-DSA-65 public key in SFX V4 sigblock.".to_string());
    }

    let pinned_ed = expected_ed25519_pubkey
        .copied()
        .or_else(pinned_ed25519_pubkey);
    if expected_ed25519_pubkey.is_none() && require_pinned_v3() && pinned_ed.is_none() {
        return Err(
            "SECURITY: Runtime requires a pinned Ed25519 public key, but TCI_TRUSTED_PUBKEY_HEX is missing."
                .to_string(),
        );
    }
    if let Some(pin) = pinned_ed {
        if ed_pk != pin {
            return Err(
                "SECURITY: SFX V4 Ed25519 public key does not match trusted runtime pin."
                    .to_string(),
            );
        }
    }

    let pinned_pq = expected_pq_pubkey_sha256
        .copied()
        .or_else(pinned_pq_pubkey_sha256);
    if expected_pq_pubkey_sha256.is_none() && require_hybrid_v4() && pinned_pq.is_none() {
        return Err(
            "SECURITY: Runtime requires a pinned ML-DSA-65 public key SHA-256, but TCI_TRUSTED_PQ_PUBKEY_SHA256 is missing."
                .to_string(),
        );
    }
    if let Some(pq_pin) = pinned_pq {
        if actual_pq_sha != pq_pin {
            return Err(
                "SECURITY: SFX V4 ML-DSA-65 public key SHA-256 does not match trusted runtime pin."
                    .to_string(),
            );
        }
    }

    let footer_end = footer
        .sigblock_offset
        .checked_add(footer.sigblock_size)
        .and_then(|v| v.checked_add(TCI_FOOTER_SIZE_V4 as u64))
        .ok_or_else(|| "SECURITY: Overflow computing SFX V4 footer end.".to_string())?;
    verify_pe_trailer_integrity(exe_path, footer.runtime_size, footer_end)?;

    let actual_runtime_sha = compute_runtime_sha256(exe_path, footer.runtime_size)?;
    if actual_runtime_sha != footer.runtime_sha256 {
        return Err("SECURITY: Runtime stub SHA-256 mismatch in SFX V4 verification.".to_string());
    }

    let is_setup = footer.payload_size > 0;
    let domain = if is_setup {
        SFX_V4_DOMAIN_SETUP
    } else {
        SFX_V4_DOMAIN_UNINSTALLER
    };
    let ed_sig_slice = if is_setup {
        ed_entry.setup_signature.as_slice()
    } else {
        ed_entry.uninstaller_signature.as_slice()
    };
    let pq_sig_slice = if is_setup {
        pq_entry.setup_signature.as_slice()
    } else {
        pq_entry.uninstaller_signature.as_slice()
    };

    if ed_sig_slice.iter().all(|&b| b == 0) || pq_sig_slice.iter().all(|&b| b == 0) {
        return Err("SECURITY: Missing signature bytes in SFX V4 sigblock.".to_string());
    }

    let pubkey_pairs = [
        (SIG_ALG_ED25519, ed_entry.pubkey.as_slice()),
        (SIG_ALG_ML_DSA_65, pq_entry.pubkey.as_slice()),
    ];
    let msg = build_v4_signing_message(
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
        footer.sigblock_offset,
        footer.sigblock_size,
        &pubkey_pairs,
    );

    // 1. Classical Ed25519 verification (strict)
    let ed_vk = VerifyingKey::from_bytes(&ed_pk)
        .map_err(|e| format!("SECURITY: Invalid Ed25519 public key in SFX V4 sigblock: {}", e))?;
    let ed_sig_arr: [u8; 64] = ed_sig_slice
        .try_into()
        .map_err(|_| "SECURITY: Invalid Ed25519 signature size in SFX V4 sigblock.".to_string())?;
    let ed_sig = Signature::from_bytes(&ed_sig_arr);
    ed_vk
        .verify_strict(&msg, &ed_sig)
        .map_err(|e| format!("SECURITY: SFX V4 Ed25519 signature verification failed: {}", e))?;

    // 2. Post-quantum FIPS 204 ML-DSA-65 verification (AND semantics: both must pass)
    let enc_ml_vk = EncodedVerifyingKey::<MlDsa65>::try_from(pq_entry.pubkey.as_slice())
        .map_err(|_| "SECURITY: Invalid ML-DSA-65 public key length in SFX V4 sigblock.".to_string())?;
    let ml_vk = MlDsaVerifyingKey::<MlDsa65>::decode(&enc_ml_vk);
    let enc_ml_sig = EncodedSignature::<MlDsa65>::try_from(pq_sig_slice)
        .map_err(|_| "SECURITY: Invalid ML-DSA-65 signature length in SFX V4 sigblock.".to_string())?;
    let ml_sig = MlDsaSignature::<MlDsa65>::decode(&enc_ml_sig).ok_or_else(|| {
        "SECURITY: Malformed ML-DSA-65 signature encoding in SFX V4 sigblock.".to_string()
    })?;
    ml_vk.verify(&msg, &ml_sig).map_err(|e| {
        format!(
            "SECURITY: SFX V4 ML-DSA-65 post-quantum signature verification failed: {}",
            e
        )
    })?;

    Ok(())
}

/// Enforces runtime footer policy (rejecting V1/V2 and enforcing V4 when hybrid is pinned)
/// and verifies cryptographic signatures for V3 or V4.
pub fn verify_sfx_footer(exe_path: &Path, footer: &TciFooter) -> Result<(), String> {
    enforce_footer_policy(footer, require_pinned_v3())?;
    match footer.format_version {
        4 => verify_v4_footer(exe_path, footer, None, None),
        3 => verify_v3_footer(exe_path, footer, None),
        _ => Err("SECURITY: Unsupported SFX footer format version.".to_string()),
    }
}

/// Reads the `TciFooter` from an executable path.
/// Supports unsigned binaries (footer at EOF) and Authenticode-signed binaries
/// (trailing `WIN_CERTIFICATE` signature after the footer), across V4, V3, V2, and V1 formats.
pub fn read_footer_from_path(exe_path: &Path) -> Option<TciFooter> {
    let mut file = File::open(exe_path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < TCI_FOOTER_SIZE as u64 {
        return None;
    }

    // 1. Fast path: check V4 (216 bytes) at exact EOF
    if file_len >= TCI_FOOTER_SIZE_V4 as u64 {
        let mut eof_v4 = [0u8; TCI_FOOTER_SIZE_V4];
        if file
            .seek(SeekFrom::End(-(TCI_FOOTER_SIZE_V4 as i64)))
            .is_ok()
            && file.read_exact(&mut eof_v4).is_ok()
        {
            if let Some(footer) = TciFooter::from_v4_bytes(&eof_v4) {
                let footer_start = file_len - TCI_FOOTER_SIZE_V4 as u64;
                if validate_footer_bounds(&footer, footer_start) {
                    return Some(footer);
                }
            }
        }
    }

    // 2. Fast path: check V3 (360 bytes) at exact EOF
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

    // 3. Fast path: check V1/V2 (136 bytes) at exact EOF
    let mut eof_buf = [0u8; TCI_FOOTER_SIZE];
    file.seek(SeekFrom::End(-(TCI_FOOTER_SIZE as i64))).ok()?;
    file.read_exact(&mut eof_buf).ok()?;
    if let Some(footer) = TciFooter::from_bytes(&eof_buf) {
        let footer_start = file_len - TCI_FOOTER_SIZE as u64;
        if validate_footer_bounds(&footer, footer_start) {
            return Some(footer);
        }
    }

    // 4. Authenticode-signed path: scan backwards up to 128 KB from EOF for V4, V3, V2, or V1 magic
    let scan_window = file_len.min(131072) as usize;
    let window_start = file_len - scan_window as u64;
    let mut tail = vec![0u8; scan_window];
    file.seek(SeekFrom::Start(window_start)).ok()?;
    file.read_exact(&mut tail).ok()?;

    if scan_window >= TCI_FOOTER_SIZE {
        for end in (TCI_FOOTER_SIZE..=scan_window).rev() {
            let magic_slice = &tail[end - 16..end];
            if magic_slice == TCI_FOOTER_MAGIC_V4 && end >= TCI_FOOTER_SIZE_V4 {
                let candidate = &tail[end - TCI_FOOTER_SIZE_V4..end];
                if let Some(footer) = TciFooter::from_v4_bytes(candidate) {
                    let candidate_footer_start = window_start + (end - TCI_FOOTER_SIZE_V4) as u64;
                    if validate_footer_bounds(&footer, candidate_footer_start) {
                        return Some(footer);
                    }
                }
            } else if magic_slice == TCI_FOOTER_MAGIC_V3 && end >= TCI_FOOTER_SIZE_V3 {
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

/// Reads, verifies (Ed25519 for V3, hybrid Ed25519 + ML-DSA-65 for V4),
/// and unarmors the appended `AppManifest` from the given executable.
pub fn read_appended_manifest_checked(exe_path: &Path) -> Result<Option<AppManifest>, String> {
    let footer = match read_footer_from_path(exe_path) {
        Some(f) => f,
        None => return Ok(None),
    };

    verify_sfx_footer(exe_path, &footer)?;

    if footer.manifest_size == 0 || footer.manifest_size > MAX_MANIFEST_BYTES {
        return Err("CORRUPTED: Appended manifest size is invalid.".to_string());
    }

    let mut file = File::open(exe_path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(footer.manifest_offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; footer.manifest_size as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;

    if footer.format_version == 3 || footer.format_version == 4 {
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
    }

    let manifest = serde_json::from_slice::<AppManifest>(&buf)
        .map_err(|e| format!("CORRUPTED: Invalid appended manifest JSON: {}", e))?;
    Ok(Some(manifest))
}

/// Reads and unarmors the appended `AppManifest` from the given executable.
/// Fails closed if SFX V3/V4 verification fails.
pub fn read_appended_manifest(exe_path: &Path) -> Option<AppManifest> {
    read_appended_manifest_checked(exe_path).ok().flatten()
}

/// Reads, verifies (V3 Ed25519 or V4 Hybrid Ed25519 + ML-DSA-65), and unarmors the appended `ui.zip` bytes,
/// verifying SHA-256 against the plaintext UI archive.
pub fn read_appended_ui_zip(exe_path: &Path) -> Result<Option<Vec<u8>>, String> {
    let footer = match read_footer_from_path(exe_path) {
        Some(f) if f.ui_size > 0 => f,
        _ => return Ok(None),
    };

    verify_sfx_footer(exe_path, &footer)?;

    if footer.ui_size > MAX_UI_ARCHIVE_BYTES {
        return Err("CORRUPTED: Appended UI archive exceeds maximum allowed size.".to_string());
    }
    let mut file = File::open(exe_path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(footer.ui_offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; footer.ui_size as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;

    if footer.format_version == 3 || footer.format_version == 4 {
        transform_armor_v3_bytes(
            &mut buf,
            &footer.manifest_sha256,
            &footer.ui_sha256,
            footer.runtime_size,
            ARMOR_SECTION_UI,
        );
    }

    let mut hasher = Sha256::new();
    hasher.update(&buf);
    let digest: [u8; 32] = hasher.finalize().into();
    if digest != footer.ui_sha256 {
        return Err("CORRUPTED: UI bundle SHA-256 verification failed.".to_string());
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

/// Writes `<install_dir>\uninstall.exe` WITHOUT copying the embedded payload.
/// - For SFX V4: verifies hybrid Ed25519 + ML-DSA-65 signature, copies `[runtime][ui][manifest][sigblock]` verbatim,
///   and emits a valid stripped V4 footer (`payload_size = 0`).
/// - For SFX V3: verifies Ed25519 signature, copies `[runtime][ui][manifest]` verbatim,
///   and emits a valid stripped V3 footer using `uninstaller_signature`.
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
            verify_sfx_footer(current_exe, &footer)?;

            let mut src = File::open(current_exe).map_err(|e| e.to_string())?;
            let write_res = (|| -> Result<(), String> {
                let mut out = create_exclusive_temp_file(&tmp_dest)?;

                // 1. Copy runtime stub (zeroing PE Authenticode CheckSum + Security Dir so stripped uninstall.exe is clean unsigned PE)
                let mut runtime_reader = SectionReader::open(current_exe, 0, footer.runtime_size)
                    .map_err(|e| e.to_string())?;
                let header_len = footer.runtime_size.min(4096) as usize;
                let mut header_buf = vec![0u8; header_len];
                runtime_reader
                    .read_exact(&mut header_buf)
                    .map_err(|e| e.to_string())?;
                if let Some(layout) = parse_pe_authenticode_layout(&header_buf, footer.runtime_size)
                {
                    zero_range_in_chunk(&mut header_buf, 0, layout.checksum_offset, 4);
                    zero_range_in_chunk(&mut header_buf, 0, layout.security_dir_offset, 8);
                }
                out.write_all(&header_buf).map_err(|e| e.to_string())?;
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
                    out.write_all(&manifest_buf).map_err(|e| e.to_string())?;
                    offset += footer.manifest_size;
                }

                // 5. Write updated V4 (sigblock + footer) or V3 footer with payload_size = 0
                if footer.format_version == 4 {
                    let sigblock_offset = offset;
                    src.seek(SeekFrom::Start(footer.sigblock_offset))
                        .map_err(|e| e.to_string())?;
                    let mut sigblock_buf = vec![0u8; footer.sigblock_size as usize];
                    src.read_exact(&mut sigblock_buf).map_err(|e| e.to_string())?;
                    out.write_all(&sigblock_buf).map_err(|e| e.to_string())?;

                    let new_footer = TciFooter {
                        runtime_size: footer.runtime_size,
                        ui_offset,
                        ui_size: footer.ui_size,
                        payload_offset,
                        payload_size: 0,
                        manifest_offset,
                        manifest_size: footer.manifest_size,
                        sigblock_offset,
                        sigblock_size: footer.sigblock_size,
                        payload_sha256: zero_payload_sha,
                        ui_sha256: footer.ui_sha256,
                        manifest_sha256: footer.manifest_sha256,
                        runtime_sha256: footer.runtime_sha256,
                        format_version: 4,
                        is_v2_armored: true,
                        ..Default::default()
                    };
                    out.write_all(&new_footer.to_v4_bytes())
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
                        sigblock_offset: 0,
                        sigblock_size: 0,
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
                }

                out.flush().map_err(|e| e.to_string())?;
                out.sync_all().map_err(|e| e.to_string())?;
                Ok(())
            })();

            if let Err(e) = write_res {
                let _ = fs::remove_file(&tmp_dest);
                return Err(e);
            }
            let parent_dir = uninstaller_dest.parent().unwrap_or_else(|| Path::new("."));
            crate::safe_fs::safe_replace_file_from_temp(parent_dir, &tmp_dest, uninstaller_dest)
                .map_err(|e| {
                    let _ = fs::remove_file(&tmp_dest);
                    format!("Failed moving uninstaller into place: {}", e)
                })?;
            return Ok(());
        }
    }

    if require_pinned_v3() {
        return Err(
            "SECURITY: Refusing to copy unverified runtime without signed SFX V3/V4 footer because runtime requires publisher pinning."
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
    let parent_dir = uninstaller_dest.parent().unwrap_or_else(|| Path::new("."));
    crate::safe_fs::safe_replace_file_from_temp(parent_dir, &tmp_dest, uninstaller_dest).map_err(
        |e| {
            let _ = fs::remove_file(&tmp_dest);
            format!("Failed to write uninstaller executable: {}", e)
        },
    )
}
