use std::io::Read;
use std::path::Path;
use sha2::{Digest, Sha256};
use crate::extractor::sanitize_archive_entry_path;
use crate::models::InstalledCertificateEntry;
use crate::registry::is_dry_run;
use crate::safe_fs::{is_reparse_point, safe_open_read, verify_path_contained_no_reparse};

const ALLOWED_STORES: [&str; 4] = ["Root", "TrustedPublisher", "CA", "My"];

/// Normalizes and validates the Windows certificate store name against the allow-list.
pub fn normalize_allowed_store(store: &str) -> Result<&'static str, String> {
    let trimmed = store.trim();
    for &allowed in &ALLOWED_STORES {
        if trimmed.eq_ignore_ascii_case(allowed) {
            return Ok(allowed);
        }
    }
    Err(format!(
        "SECURITY: Unsupported certificate store '{}'. Allowed stores: Root, TrustedPublisher, CA, My.",
        store
    ))
}

/// Normalizes and validates certificate store scope.
pub fn normalize_allowed_scope(scope: &str) -> Result<&'static str, String> {
    let trimmed = scope.trim();
    if trimmed.eq_ignore_ascii_case("currentUser") || trimmed.eq_ignore_ascii_case("perUser") {
        Ok("currentUser")
    } else if trimmed.eq_ignore_ascii_case("localMachine")
        || trimmed.eq_ignore_ascii_case("perMachine")
        || trimmed.eq_ignore_ascii_case("machine")
    {
        Ok("localMachine")
    } else {
        Err(format!(
            "SECURITY: Unsupported certificate scope '{}'. Allowed scopes: currentUser, localMachine.",
            scope
        ))
    }
}

fn decode_base64_clean(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            break;
        }
        let val: u32 = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("INVALID_CERT: Illegal character in PEM certificate body.".to_string()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }

    Ok(out)
}

/// Parses an X.509 certificate in either PEM (`-----BEGIN CERTIFICATE-----`) or ASN.1 DER format.
pub fn parse_certificate_bytes(raw: &[u8]) -> Result<Vec<u8>, String> {
    let stripped = raw.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(raw);
    let trimmed_start = stripped
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|idx| &stripped[idx..])
        .unwrap_or(&[]);

    if trimmed_start.starts_with(b"-----BEGIN CERTIFICATE-----") {
        let text = std::str::from_utf8(trimmed_start)
            .map_err(|_| "INVALID_CERT: PEM certificate is not valid UTF-8.".to_string())?;
        let begin_marker = "-----BEGIN CERTIFICATE-----";
        let end_marker = "-----END CERTIFICATE-----";
        let start_idx = text
            .find(begin_marker)
            .ok_or_else(|| "INVALID_CERT: Missing PEM BEGIN marker.".to_string())?
            + begin_marker.len();
        let end_idx = text[start_idx..]
            .find(end_marker)
            .ok_or_else(|| "INVALID_CERT: Missing PEM END marker.".to_string())?
            + start_idx;
        let der = decode_base64_clean(&text[start_idx..end_idx])?;
        if der.len() < 32 || der[0] != 0x30 {
            return Err("INVALID_CERT: Decoded PEM payload is not a valid ASN.1 DER X.509 certificate.".to_string());
        }
        return Ok(der);
    }

    if raw.len() < 32 || raw[0] != 0x30 {
        return Err("INVALID_CERT: Expected valid X.509 DER SEQUENCE or PEM certificate.".to_string());
    }

    Ok(raw.to_vec())
}

/// Computes lowercase SHA-256 hex digest over DER-encoded certificate bytes.
pub fn compute_cert_sha256_hex(der_bytes: &[u8]) -> String {
    let digest = Sha256::digest(der_bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push_str(&format!("{:02x}", byte));
    }
    hex
}

pub fn normalize_sha256_thumbprint(expected_hex: &str) -> Result<String, String> {
    let normalized_expected: String = expected_hex
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != ':')
        .map(|c| c.to_ascii_lowercase())
        .collect();

    if normalized_expected.len() != 64 || !normalized_expected.chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err(
            "INVALID_THUMBPRINT: Expected a 64-character SHA-256 hex thumbprint for certificate pinning."
                .to_string(),
        );
    }
    Ok(normalized_expected)
}

/// Verifies that the certificate's SHA-256 digest matches the expected pinned thumbprint.
pub fn verify_cert_thumbprint(der_bytes: &[u8], expected_hex: &str) -> Result<(), String> {
    let normalized_expected = normalize_sha256_thumbprint(expected_hex)?;
    let actual = compute_cert_sha256_hex(der_bytes);
    if actual != normalized_expected {
        return Err(format!(
            "SECURITY: Certificate SHA-256 thumbprint mismatch (expected {}, got {}).",
            normalized_expected, actual
        ));
    }
    Ok(())
}

/// Installs a bundled X.509 certificate with mandatory SHA-256 thumbprint pinning and Root CA policy enforcement.
/// Returns lifecycle tracking metadata (`InstalledCertificateEntry`) for uninstall/rollback.
pub fn install_certificate_file_with_policy(
    install_dir: &Path,
    relative_path: &str,
    store_name: &str,
    scope: &str,
    expected_sha256: Option<&str>,
    remove_on_uninstall: bool,
    allow_root_ca: bool,
) -> Result<InstalledCertificateEntry, String> {
    if is_reparse_point(install_dir) {
        return Err(
            "SECURITY: Refusing certificate installation inside a symlink/junction directory."
                .to_string(),
        );
    }

    let pinned_raw = expected_sha256
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "MISSING_THUMBPRINT: Certificate installation requires a pinned 64-character SHA-256 thumbprint."
                .to_string()
        })?;

    let canonical_store = normalize_allowed_store(store_name)?;
    let canonical_scope = normalize_allowed_scope(scope)?;
    if canonical_store == "Root" {
        #[cfg(not(feature = "root-ca-install"))]
        {
            let _ = allow_root_ca;
            return Err(
                "SECURITY: Installing certificates into the Windows 'Root' CA store is disabled by default. Recompile with Cargo feature 'root-ca-install' and set allowRootCa=true in the signed manifest."
                    .to_string(),
            );
        }
        #[cfg(feature = "root-ca-install")]
        if !allow_root_ca {
            return Err(
                "SECURITY: Installing into the Windows 'Root' store requires explicit allowRootCa=true in the signed manifest."
                    .to_string(),
            );
        }
    }

    let clean_rel = sanitize_archive_entry_path(relative_path).ok_or_else(|| {
        format!(
            "SECURITY: Invalid certificate relative path '{}'.",
            relative_path
        )
    })?;
    let cert_path = install_dir.join(&clean_rel);
    if !cert_path.exists() || !cert_path.is_file() {
        return Err(format!(
            "CERTIFICATE_NOT_FOUND: Certificate file '{}' does not exist in install directory.",
            clean_rel.display()
        ));
    }
    verify_path_contained_no_reparse(install_dir, &cert_path)?;

    let mut cert_file = safe_open_read(install_dir, &cert_path)?;
    let mut raw = Vec::new();
    cert_file
        .read_to_end(&mut raw)
        .map_err(|e| format!("Failed reading certificate file {:?}: {}", cert_path, e))?;
    let der = parse_certificate_bytes(&raw)?;
    let normalized_pin = normalize_sha256_thumbprint(pinned_raw)?;
    verify_cert_thumbprint(&der, &normalized_pin)?;

    if is_dry_run() {
        return Ok(InstalledCertificateEntry {
            sha256_thumbprint: normalized_pin,
            store: canonical_store.to_string(),
            scope: canonical_scope.to_string(),
            added_by_tci: false,
            remove_on_uninstall,
        });
    }

    let added_by_tci = install_der_to_windows_store(&der, &normalized_pin, canonical_store, canonical_scope)?;

    Ok(InstalledCertificateEntry {
        sha256_thumbprint: normalized_pin,
        store: canonical_store.to_string(),
        scope: canonical_scope.to_string(),
        added_by_tci,
        remove_on_uninstall,
    })
}

/// Installs a bundled X.509 certificate (`.cer` / `.crt`, DER or PEM) into the Windows certificate store
/// using native Win32 CryptoAPI (`CertOpenStore` + `CertAddEncodedCertificateToStore`) without shelling out.
/// Requires a pinned SHA-256 thumbprint (`MISSING_THUMBPRINT` if omitted).
pub fn install_certificate_file(
    install_dir: &Path,
    relative_path: &str,
    store_name: &str,
    scope: &str,
    expected_sha256: Option<&str>,
) -> Result<(), String> {
    install_certificate_file_with_policy(
        install_dir,
        relative_path,
        store_name,
        scope,
        expected_sha256,
        false,
        false,
    )
    .map(|_| ())
}

/// Removes a previously installed certificate matching `expected_sha256` from the specified Windows store/scope.
/// Returns `Ok(true)` if a matching certificate was found and deleted.
pub fn remove_certificate_by_thumbprint(
    expected_sha256: &str,
    store_name: &str,
    scope: &str,
) -> Result<bool, String> {
    let canonical_store = normalize_allowed_store(store_name)?;
    let canonical_scope = normalize_allowed_scope(scope)?;
    let normalized_pin = normalize_sha256_thumbprint(expected_sha256)?;

    if is_dry_run() {
        return Ok(false);
    }

    remove_cert_from_windows_store(&normalized_pin, canonical_store, canonical_scope)
}

#[cfg(target_os = "windows")]
fn store_location_id(scope: &str) -> u32 {
    use windows_sys::Win32::Security::Cryptography::{
        CERT_SYSTEM_STORE_CURRENT_USER_ID, CERT_SYSTEM_STORE_LOCAL_MACHINE_ID,
    };
    if scope.eq_ignore_ascii_case("localMachine")
        || scope.eq_ignore_ascii_case("perMachine")
        || scope.eq_ignore_ascii_case("machine")
    {
        CERT_SYSTEM_STORE_LOCAL_MACHINE_ID
    } else {
        CERT_SYSTEM_STORE_CURRENT_USER_ID
    }
}

#[cfg(target_os = "windows")]
fn store_contains_sha256(
    h_store: windows_sys::Win32::Security::Cryptography::HCERTSTORE,
    expected_sha256: &str,
) -> bool {
    use windows_sys::Win32::Security::Cryptography::{
        CertEnumCertificatesInStore, CertFreeCertificateContext, CERT_CONTEXT,
    };
    unsafe {
        let mut ctx: *const CERT_CONTEXT = std::ptr::null();
        loop {
            ctx = CertEnumCertificatesInStore(h_store, ctx);
            if ctx.is_null() {
                break;
            }
            let der_slice = std::slice::from_raw_parts(
                (*ctx).pbCertEncoded,
                (*ctx).cbCertEncoded as usize,
            );
            if compute_cert_sha256_hex(der_slice) == expected_sha256 {
                CertFreeCertificateContext(ctx);
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn install_der_to_windows_store(
    der: &[u8],
    normalized_sha256: &str,
    store_name: &str,
    scope: &str,
) -> Result<bool, String> {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Security::Cryptography::{
        CertAddEncodedCertificateToStore, CertCloseStore, CertOpenStore,
        CERT_STORE_ADD_REPLACE_EXISTING, CERT_STORE_OPEN_EXISTING_FLAG, CERT_STORE_PROV_SYSTEM_W,
        CERT_SYSTEM_STORE_LOCATION_SHIFT, PKCS_7_ASN_ENCODING, X509_ASN_ENCODING,
    };

    let wide_store: Vec<u16> = store_name.encode_utf16().chain(std::iter::once(0)).collect();
    let location_id = store_location_id(scope);
    let flags = (location_id << CERT_SYSTEM_STORE_LOCATION_SHIFT) | CERT_STORE_OPEN_EXISTING_FLAG;
    let encoding = X509_ASN_ENCODING | PKCS_7_ASN_ENCODING;

    unsafe {
        let h_store = CertOpenStore(
            CERT_STORE_PROV_SYSTEM_W,
            encoding,
            0,
            flags,
            wide_store.as_ptr() as *const core::ffi::c_void,
        );
        if h_store.is_null() {
            let err = GetLastError();
            return Err(format!(
                "WIN32_CERT_ERROR: Failed to open certificate store '{}' (scope '{}', Win32 error {}).",
                store_name, scope, err
            ));
        }

        let already_existed = store_contains_sha256(h_store, normalized_sha256);

        let ok = CertAddEncodedCertificateToStore(
            h_store,
            encoding,
            der.as_ptr(),
            der.len() as u32,
            CERT_STORE_ADD_REPLACE_EXISTING,
            std::ptr::null_mut(),
        );
        let err = if ok == 0 { GetLastError() } else { 0 };
        CertCloseStore(h_store, 0);

        if ok == 0 {
            return Err(format!(
                "WIN32_CERT_ERROR: Failed to add certificate to store '{}' (Win32 error {}).",
                store_name, err
            ));
        }

        Ok(!already_existed)
    }
}

#[cfg(not(target_os = "windows"))]
fn install_der_to_windows_store(
    _der: &[u8],
    _normalized_sha256: &str,
    _store_name: &str,
    _scope: &str,
) -> Result<bool, String> {
    Ok(true)
}

#[cfg(target_os = "windows")]
fn remove_cert_from_windows_store(
    normalized_sha256: &str,
    store_name: &str,
    scope: &str,
) -> Result<bool, String> {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Security::Cryptography::{
        CertCloseStore, CertDeleteCertificateFromStore, CertEnumCertificatesInStore, CertOpenStore,
        CERT_CONTEXT, CERT_STORE_OPEN_EXISTING_FLAG, CERT_STORE_PROV_SYSTEM_W,
        CERT_SYSTEM_STORE_LOCATION_SHIFT, PKCS_7_ASN_ENCODING, X509_ASN_ENCODING,
    };

    let wide_store: Vec<u16> = store_name.encode_utf16().chain(std::iter::once(0)).collect();
    let location_id = store_location_id(scope);
    let flags = (location_id << CERT_SYSTEM_STORE_LOCATION_SHIFT) | CERT_STORE_OPEN_EXISTING_FLAG;
    let encoding = X509_ASN_ENCODING | PKCS_7_ASN_ENCODING;

    unsafe {
        let h_store = CertOpenStore(
            CERT_STORE_PROV_SYSTEM_W,
            encoding,
            0,
            flags,
            wide_store.as_ptr() as *const core::ffi::c_void,
        );
        if h_store.is_null() {
            let err = GetLastError();
            return Err(format!(
                "WIN32_CERT_ERROR: Failed to open certificate store '{}' (scope '{}', Win32 error {}).",
                store_name, scope, err
            ));
        }

        let mut deleted = false;
        let mut ctx: *const CERT_CONTEXT = std::ptr::null();
        loop {
            ctx = CertEnumCertificatesInStore(h_store, ctx);
            if ctx.is_null() {
                break;
            }
            let der_slice = std::slice::from_raw_parts(
                (*ctx).pbCertEncoded,
                (*ctx).cbCertEncoded as usize,
            );
            if compute_cert_sha256_hex(der_slice) == normalized_sha256 {
                // Note: CertDeleteCertificateFromStore always frees `ctx`, so never call CertFreeCertificateContext afterward.
                let ok = CertDeleteCertificateFromStore(ctx);
                if ok == 0 {
                    let err = GetLastError();
                    CertCloseStore(h_store, 0);
                    return Err(format!(
                        "WIN32_CERT_ERROR: Failed to delete certificate from store '{}' (Win32 error {}).",
                        store_name, err
                    ));
                }
                deleted = true;
                break;
            }
        }

        CertCloseStore(h_store, 0);
        Ok(deleted)
    }
}

#[cfg(not(target_os = "windows"))]
fn remove_cert_from_windows_store(
    _normalized_sha256: &str,
    _store_name: &str,
    _scope: &str,
) -> Result<bool, String> {
    Ok(false)
}
