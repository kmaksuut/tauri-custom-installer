use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier, Mutex};
use ed25519_dalek::{Signer, SigningKey};
use ml_dsa::{Keypair, MlDsa65, SigningKey as MlDsaSigningKey};
use sha2::{Digest, Sha256};
use tauri_custom_installer_core::certs::{
    install_certificate_file, install_certificate_file_with_policy, verify_cert_thumbprint,
};
use tauri_custom_installer_core::commands::{
    is_allowed_hook_registry_key, run_declarative_hooks, run_declarative_hooks_in_tx,
    validate_external_url, validate_install_options_bounds,
};
use tauri_custom_installer_core::extractor::{
    check_compression_ratio, check_extraction_limits, extract_payload_staged, request_cancel,
    sanitize_archive_entry_path, write_install_manifest,
};
use tauri_custom_installer_core::footer::{
    build_v3_signing_message, build_v4_signing_message, encode_v4_sigblock, enforce_footer_policy,
    enforce_footer_policy_with_hybrid, inspect_runtime_pin_bytes, parse_v4_sigblock,
    read_appended_manifest_checked, read_appended_ui_zip, read_footer_from_path,
    transform_armor_v3_bytes, validate_footer_bounds, verify_v3_footer, verify_v4_footer,
    write_stripped_uninstaller, TciFooter, V4SigEntry, ARMOR_SECTION_MANIFEST, ARMOR_SECTION_UI,
    MAX_SIGBLOCK_BYTES, ML_DSA_65_PUBKEY_BYTES, ML_DSA_65_SIG_BYTES, SFX_V3_DOMAIN_SETUP,
    SFX_V3_DOMAIN_UNINSTALLER, SFX_V4_DOMAIN_SETUP, SFX_V4_DOMAIN_UNINSTALLER, SIG_ALG_ED25519,
    SIG_ALG_ML_DSA_65, TCI_FOOTER_SIZE_V3, TCI_FOOTER_SIZE_V4, TCI_RUNTIME_PIN_RECORD,
    TCI_RUNTIME_PIN_RECORD_SIZE,
};
use tauri_custom_installer_core::models::{
    AppManifest, CertificateConfig, FileAssociation, HookAction, HookErrorPolicy, InstallManifest,
    InstallOptions, InstalledCertificateEntry, UninstallOptions,
};
use tauri_custom_installer_core::process::{
    check_running_process_in_dir, close_running_app_processes_strict,
};
use tauri_custom_installer_core::registry::{
    normalize_and_validate_file_extension, normalize_and_validate_url_scheme,
    register_full_installation_with_snapshot, restore_and_remove_registry_entries,
};
use tauri_custom_installer_core::safe_fs::{
    atomic_write_file, create_restricted_directory, has_reparse_ancestor, is_reparse_point,
    lock_verified_executable, safe_create_dir_all, safe_create_file, safe_open_read,
    safe_remove_dir_tree, safe_remove_empty_dir, safe_remove_file, verify_path_contained_no_reparse,
};
use tauri_custom_installer_core::shortcuts::remove_shortcuts;
use tauri_custom_installer_core::transaction::InstallTransaction;
use tauri_custom_installer_core::uninstaller::{
    filter_uninstall_certificates, filter_uninstall_file_associations, filter_uninstall_url_schemes,
    resolve_authoritative_uninstall_dir,
};

static DRY_RUN_ENV_LOCK: Mutex<()> = Mutex::new(());
static EXTRACTION_CANCEL_LOCK: Mutex<()> = Mutex::new(());

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("{}-{}-{}", prefix, std::process::id(), nonce));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn build_signed_v3_test_exe(out_path: &Path, signing_key: &SigningKey) -> (Vec<u8>, [u8; 32]) {
    let runtime = b"MZ_TEST_RUNTIME_STUB_BYTES_0123456789_ABCDEF".to_vec();
    let ui_plain = b"PK_TEST_UI_ARCHIVE".to_vec();
    let payload = b"PAYLOAD_ARCHIVE_BYTES".to_vec();
    let manifest_json = serde_json::to_vec(&serde_json::json!({
        "appName": "AuditApp",
        "appId": "com.audit.app",
        "version": "0.3.0",
        "publisher": "Audit Corp",
        "executableName": "audit.exe"
    }))
    .unwrap();

    let runtime_sha: [u8; 32] = Sha256::digest(&runtime).into();
    let ui_sha: [u8; 32] = Sha256::digest(&ui_plain).into();
    let payload_sha: [u8; 32] = Sha256::digest(&payload).into();
    let manifest_sha: [u8; 32] = Sha256::digest(&manifest_json).into();

    let runtime_size = runtime.len() as u64;
    let mut ui_armored = ui_plain;
    transform_armor_v3_bytes(
        &mut ui_armored,
        &manifest_sha,
        &ui_sha,
        runtime_size,
        ARMOR_SECTION_UI,
    );
    let mut manifest_armored = manifest_json;
    transform_armor_v3_bytes(
        &mut manifest_armored,
        &manifest_sha,
        &ui_sha,
        runtime_size,
        ARMOR_SECTION_MANIFEST,
    );

    let ui_offset = runtime_size;
    let ui_size = ui_armored.len() as u64;
    let payload_offset = ui_offset + ui_size;
    let payload_size = payload.len() as u64;
    let manifest_offset = payload_offset + payload_size;
    let manifest_size = manifest_armored.len() as u64;

    let setup_msg = build_v3_signing_message(
        SFX_V3_DOMAIN_SETUP,
        runtime_size,
        &runtime_sha,
        ui_offset,
        ui_size,
        &ui_sha,
        payload_offset,
        payload_size,
        &payload_sha,
        manifest_offset,
        manifest_size,
        &manifest_sha,
    );
    let uninst_msg = build_v3_signing_message(
        SFX_V3_DOMAIN_UNINSTALLER,
        runtime_size,
        &runtime_sha,
        ui_offset,
        ui_size,
        &ui_sha,
        ui_offset + ui_size,
        0,
        &[0u8; 32],
        ui_offset + ui_size,
        manifest_size,
        &manifest_sha,
    );

    let pubkey_bytes = signing_key.verifying_key().to_bytes();
    let setup_sig = signing_key.sign(&setup_msg).to_bytes();
    let uninst_sig = signing_key.sign(&uninst_msg).to_bytes();

    let footer = TciFooter {
        runtime_size,
        ui_offset,
        ui_size,
        payload_offset,
        payload_size,
        manifest_offset,
        manifest_size,
        sigblock_offset: 0,
        sigblock_size: 0,
        payload_sha256: payload_sha,
        ui_sha256: ui_sha,
        manifest_sha256: manifest_sha,
        runtime_sha256: runtime_sha,
        ed25519_pubkey: pubkey_bytes,
        setup_signature: setup_sig,
        uninstaller_signature: uninst_sig,
        format_version: 3,
        is_v2_armored: true,
    };

    let mut full = Vec::new();
    full.extend_from_slice(&runtime);
    full.extend_from_slice(&ui_armored);
    full.extend_from_slice(&payload);
    full.extend_from_slice(&manifest_armored);
    full.extend_from_slice(&footer.to_v3_bytes());
    fs::write(out_path, &full).unwrap();
    (full, pubkey_bytes)
}

#[test]
fn sfx_v3_ed25519_verification_tamper_and_uninstaller_stripping() {
    let dir = TempDir::new("tci-v3-sig");
    let exe_path = dir.path().join("Setup.exe");
    let signing_key = SigningKey::from_bytes(&[7u8; 32]);
    let (original, pubkey) = build_signed_v3_test_exe(&exe_path, &signing_key);

    let footer = read_footer_from_path(&exe_path).expect("V3 footer must parse");
    assert_eq!(footer.format_version, 3);
    assert!(verify_v3_footer(&exe_path, &footer, Some(&pubkey)).is_ok());

    let manifest = read_appended_manifest_checked(&exe_path)
        .expect("verified manifest read")
        .expect("manifest present");
    assert_eq!(manifest.app_id, "com.audit.app");
    assert!(read_appended_ui_zip(&exe_path).unwrap().is_some());

    // Wrong pinned pubkey must fail closed
    let wrong_pin = [9u8; 32];
    assert!(verify_v3_footer(&exe_path, &footer, Some(&wrong_pin)).is_err());

    // Stripped uninstaller must retain valid V3 signature without payload
    let uninst_path = dir.path().join("uninstall.exe");
    write_stripped_uninstaller(&exe_path, &uninst_path).expect("strip uninstaller");
    let uninst_footer = read_footer_from_path(&uninst_path).expect("uninst V3 footer");
    assert_eq!(uninst_footer.payload_size, 0);
    assert!(verify_v3_footer(&uninst_path, &uninst_footer, Some(&pubkey)).is_ok());
    assert!(read_appended_manifest_checked(&uninst_path).unwrap().is_some());

    // Single-byte tamper in runtime or signature must fail footer verification
    for tamper_idx in [0usize, original.len() - TCI_FOOTER_SIZE_V3 + 220] {
        let mut tampered = original.clone();
        tampered[tamper_idx] ^= 0x01;
        let bad_path = dir.path().join(format!("bad-footer-{}.exe", tamper_idx));
        fs::write(&bad_path, &tampered).unwrap();
        if let Some(bad_footer) = read_footer_from_path(&bad_path) {
            assert!(
                verify_v3_footer(&bad_path, &bad_footer, Some(&pubkey)).is_err(),
                "Tamper at byte {} should fail V3 footer verification",
                tamper_idx
            );
        }
    }

    // Single-byte tamper in armored UI section must fail UI archive verification
    {
        let tamper_idx = footer.ui_offset as usize;
        let mut tampered = original.clone();
        tampered[tamper_idx] ^= 0x01;
        let bad_ui_path = dir.path().join("bad-ui.exe");
        fs::write(&bad_ui_path, &tampered).unwrap();
        assert!(
            read_appended_ui_zip(&bad_ui_path).is_err(),
            "Tamper in UI section at byte {} should fail UI verification",
            tamper_idx
        );
    }

    // Single-byte tamper in armored manifest section must fail manifest verification
    {
        let tamper_idx = footer.manifest_offset as usize;
        let mut tampered = original.clone();
        tampered[tamper_idx] ^= 0x01;
        let bad_manifest_path = dir.path().join("bad-manifest.exe");
        fs::write(&bad_manifest_path, &tampered).unwrap();
        assert!(
            read_appended_manifest_checked(&bad_manifest_path).is_err(),
            "Tamper in manifest section at byte {} should fail manifest verification",
            tamper_idx
        );
    }
}

#[test]
fn footer_bounds_rejects_overlap_gap_overflow_and_out_of_order() {
    let valid = TciFooter {
        runtime_size: 100,
        ui_offset: 100,
        ui_size: 50,
        payload_offset: 150,
        payload_size: 200,
        manifest_offset: 350,
        manifest_size: 40,
        ..Default::default()
    };
    assert!(validate_footer_bounds(&valid, 390));

    // Gap between UI and payload
    let gap = TciFooter { payload_offset: 151, ..valid };
    assert!(!validate_footer_bounds(&gap, 390));

    // Overlap into runtime
    let overlap = TciFooter { ui_offset: 50, ..valid };
    assert!(!validate_footer_bounds(&overlap, 390));

    // Arithmetic overflow
    let overflow = TciFooter { ui_size: u64::MAX, ..valid };
    assert!(!validate_footer_bounds(&overflow, 390));

    // Zero runtime_size
    let zero_rt = TciFooter { runtime_size: 0, ui_offset: 0, ..valid };
    assert!(!validate_footer_bounds(&zero_rt, 390));
}

#[test]
fn archive_path_sanitizer_blocks_traversal_ads_and_reserved_names() {
    for bad in [
        "../evil.dll",
        "..\\evil.dll",
        "sub/../../evil.dll",
        "C:\\Windows\\System32\\cmd.exe",
        "\\\\server\\share\\file.exe",
        "/etc/passwd",
        "foo.txt:Zone.Identifier",
        "CON",
        "sub/NUL.txt",
        "COM1.dll",
        "LPT9",
        "",
    ] {
        assert!(
            sanitize_archive_entry_path(bad).is_none(),
            "Expected sanitizer to reject {:?}",
            bad
        );
    }

    let long_path = "a/".repeat(600);
    assert!(sanitize_archive_entry_path(&long_path).is_none());

    assert_eq!(
        sanitize_archive_entry_path("assets/icons/app.ico")
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/"),
        "assets/icons/app.ico"
    );
}

#[test]
fn uninstaller_fails_closed_without_verified_ownership_manifest() {
    let dir = TempDir::new("tci-uninst-own");
    let app_dir = dir.path().join("SomeApp");
    fs::create_dir_all(&app_dir).unwrap();
    fs::write(app_dir.join("app.exe"), b"fake").unwrap();

    // Missing .tci/manifest.json must fail closed (`UNVERIFIED_TARGET`)
    let opts = UninstallOptions {
        app_id: "com.acme.app".to_string(),
        install_dir: app_dir.to_string_lossy().to_string(),
        purge_user_data: false,
    };
    let err = resolve_authoritative_uninstall_dir(&opts, "SomeApp", "app.exe").unwrap_err();
    assert!(err.starts_with("UNVERIFIED_TARGET"), "Unexpected error: {}", err);

    // Mismatched app_id in .tci/manifest.json must also fail closed
    let manifest = InstallManifest {
        app_id: "com.other.app".to_string(),
        app_name: "OtherApp".to_string(),
        version: "1.0.0".to_string(),
        executable_name: "app.exe".to_string(),
        install_dir: app_dir.to_string_lossy().to_string(),
        ..Default::default()
    };
    write_install_manifest(&manifest).unwrap();
    let err2 = resolve_authoritative_uninstall_dir(&opts, "SomeApp", "app.exe").unwrap_err();
    assert!(err2.starts_with("UNVERIFIED_TARGET"), "Unexpected error: {}", err2);

    // Matching app_id + executable succeeds
    let valid_manifest = InstallManifest {
        app_id: "com.acme.app".to_string(),
        ..manifest
    };
    write_install_manifest(&valid_manifest).unwrap();
    let resolved = resolve_authoritative_uninstall_dir(&opts, "SomeApp", "app.exe").unwrap();
    assert_eq!(resolved, app_dir);
}

#[test]
fn certificates_require_pinned_sha256_and_root_opt_in() {
    let dir = TempDir::new("tci-cert-pin");
    let cert_path = dir.path().join("test.cer");
    // Minimal ASN.1 DER SEQUENCE >= 32 bytes
    let mut der = vec![0x30u8, 0x30];
    der.extend(vec![0x01u8; 48]);
    fs::write(&cert_path, &der).unwrap();

    // Missing pin must fail with MISSING_THUMBPRINT
    let res = install_certificate_file_with_policy(
        dir.path(),
        "test.cer",
        "TrustedPublisher",
        "currentUser",
        None,
        false,
        false,
    );
    assert!(res.unwrap_err().starts_with("MISSING_THUMBPRINT"));

    // Empty pin must fail with MISSING_THUMBPRINT
    let res_empty = install_certificate_file_with_policy(
        dir.path(),
        "test.cer",
        "TrustedPublisher",
        "currentUser",
        Some("   "),
        false,
        false,
    );
    assert!(res_empty.unwrap_err().starts_with("MISSING_THUMBPRINT"));

    // Wrong pin must fail
    let wrong_hex = "0".repeat(64);
    assert!(verify_cert_thumbprint(&der, &wrong_hex).is_err());

    // Root store without allow_root_ca must fail
    let valid_hex: String = Sha256::digest(&der).iter().map(|b| format!("{:02x}", b)).collect();
    let res_root = install_certificate_file_with_policy(
        dir.path(),
        "test.cer",
        "Root",
        "currentUser",
        Some(&valid_hex),
        false,
        false,
    );
    assert!(res_root.unwrap_err().starts_with("SECURITY:"));
}

#[test]
fn hooks_respect_required_vs_best_effort_policies() {
    let dir = TempDir::new("tci-hooks");

    // Required CopyFile on missing source must return Err
    let req_err = run_declarative_hooks(
        &[HookAction::CopyFile {
            from: "missing.txt".to_string(),
            to: "dest.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        }],
        dir.path(),
    );
    assert!(req_err.is_err());

    // BestEffort CopyFile on missing source succeeds and records warning
    let best = run_declarative_hooks(
        &[HookAction::CopyFile {
            from: "missing.txt".to_string(),
            to: "dest.txt".to_string(),
            on_error: HookErrorPolicy::BestEffort,
        }],
        dir.path(),
    )
    .unwrap();
    assert_eq!(best.warnings.len(), 1);
}

#[test]
fn process_scope_fails_closed_for_missing_install_dir() {
    let missing = Path::new("C:\\nonexistent_tci_audit_dir_12345");
    let info = check_running_process_in_dir("svchost.exe", Some(missing));
    assert!(!info.is_running);
    assert!(info.process_ids.is_empty());
}

#[test]
fn staged_extraction_rollback_restores_existing_files_and_deletes_new() {
    let _cancel_guard = EXTRACTION_CANCEL_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = TempDir::new("tci-tx-rollback");
    let target = dir.path().join("AppRoot");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("existing.txt"), b"OLD_VERSION_CONTENT").unwrap();

    // Build an in-memory ZIP with an existing overwrite + a new file
    let mut zip_buf = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut zip_buf));
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("existing.txt", opts).unwrap();
        zw.write_all(b"NEW_VERSION_CONTENT").unwrap();
        zw.start_file("new_file.dll", opts).unwrap();
        zw.write_all(b"NEW_DLL").unwrap();
        zw.finish().unwrap();
    }

    let staged = extract_payload_staged(Cursor::new(zip_buf), &target, None, |_| {}).unwrap();
    assert_eq!(fs::read(target.join("existing.txt")).unwrap(), b"NEW_VERSION_CONTENT");
    assert!(target.join("new_file.dll").exists());

    // Simulate post-extraction failure -> rollback
    staged.rollback();
    assert_eq!(fs::read(target.join("existing.txt")).unwrap(), b"OLD_VERSION_CONTENT");
    assert!(!target.join("new_file.dll").exists());
}

#[test]
fn safe_fs_containment_blocks_escape_attempts() {
    let dir = TempDir::new("tci-safefs");
    let root = dir.path().join("root");
    let outside = dir.path().join("outside.txt");
    fs::create_dir_all(&root).unwrap();
    File::create(&outside).unwrap();

    assert!(verify_path_contained_no_reparse(&root, &outside).is_err());
    assert!(safe_remove_file(&root, &outside).is_err());
    assert!(outside.exists());
}

#[test]
fn restricted_dir_and_executable_lock_prevent_squatting_and_modification() {
    let dir = TempDir::new("tci-worker-lock");
    let worker_dir = dir.path().join("restricted");
    create_restricted_directory(&worker_dir, false).expect("create restricted dir");
    // Second creation on existing directory must fail (prevents squatting)
    assert!(create_restricted_directory(&worker_dir, false).is_err());

    let exe = worker_dir.join("tci-worker.exe");
    {
        let mut f = safe_create_file(&worker_dir, &exe).expect("create worker exe");
        f.write_all(b"MZ_TEST_WORKER").unwrap();
    }

    let lock = lock_verified_executable(&worker_dir, &exe).expect("lock exe");
    assert!(lock.path().exists());

    // While lock is held (FILE_SHARE_READ only), opening for write must fail on Windows
    #[cfg(target_os = "windows")]
    {
        assert!(std::fs::OpenOptions::new().write(true).open(&exe).is_err());
    }
    drop(lock);
}

#[test]
fn external_url_validation_rejects_non_http_and_injection_chars() {
    assert!(validate_external_url("https://example.com/docs?q=1#top").is_ok());
    assert!(validate_external_url("http://localhost:8080/health").is_ok());
    assert!(validate_external_url("file:///C:/Windows/System32/calc.exe").is_err());
    assert!(validate_external_url("javascript:alert(1)").is_err());
    assert!(validate_external_url("https://example.com/\"bad").is_err());
    assert!(validate_external_url("https://example.com/has space").is_err());
    assert!(validate_external_url("https://example.com/\nnewline").is_err());
}

#[test]
fn footer_policy_unconditionally_rejects_v1_v2_and_accepts_v3() {
    let v1 = TciFooter {
        format_version: 1,
        is_v2_armored: false,
        ..Default::default()
    };
    let v2 = TciFooter {
        format_version: 2,
        is_v2_armored: true,
        ..Default::default()
    };
    let v3 = TciFooter {
        format_version: 3,
        ..Default::default()
    };
    assert!(enforce_footer_policy(&v1, true).is_err());
    assert!(enforce_footer_policy(&v1, false).is_err());
    assert!(enforce_footer_policy(&v2, true).is_err());
    assert!(enforce_footer_policy(&v2, false).is_err());
    assert!(enforce_footer_policy(&v3, true).is_ok());
    assert!(enforce_footer_policy(&v3, false).is_ok());
}

#[test]
fn safe_fs_handle_primitives_and_copy_hook_enforce_containment() {
    let dir = TempDir::new("tci-safefs-handles");
    let root = dir.path().join("install");
    let sub = root.join("nested").join("dir");
    fs::create_dir_all(&root).unwrap();

    let created = safe_create_dir_all(&root, &sub).expect("safe_create_dir_all");
    assert_eq!(created.len(), 2);
    assert!(sub.is_dir());

    let src = root.join("nested").join("src.txt");
    {
        let mut f = safe_create_file(&root, &src).expect("safe_create_file");
        f.write_all(b"HANDLE_VERIFIED_DATA").unwrap();
    }
    let mut rd = safe_open_read(&root, &src).expect("safe_open_read");
    let mut contents = Vec::new();
    std::io::Read::read_to_end(&mut rd, &mut contents).unwrap();
    assert_eq!(contents, b"HANDLE_VERIFIED_DATA");

    // Outside root must fail closed
    let outside = dir.path().join("outside.txt");
    assert!(safe_create_file(&root, &outside).is_err());
    assert!(safe_create_dir_all(&root, &dir.path().join("escape")).is_err());

    // CopyFile hook uses handle-verified primitives inside install_dir
    let report = run_declarative_hooks(
        &[HookAction::CopyFile {
            from: "nested/src.txt".to_string(),
            to: "copied/dst.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        }],
        &root,
    )
    .expect("CopyFile hook should succeed");
    assert_eq!(report.created_files.len(), 1);
    assert_eq!(
        fs::read(root.join("copied").join("dst.txt")).unwrap(),
        b"HANDLE_VERIFIED_DATA"
    );
}

#[test]
fn archive_parser_rejects_malformed_bombs_symlinks_and_traversal_in_real_archives() {
    let _cancel_guard = EXTRACTION_CANCEL_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = TempDir::new("tci-archive-parser");

    // 1. Empty / truncated / corrupted payloads
    assert!(extract_payload_staged(Cursor::new(Vec::<u8>::new()), &dir.path().join("e1"), None, |_| {}).is_err());
    assert!(extract_payload_staged(Cursor::new(vec![1u8, 2, 3]), &dir.path().join("e2"), None, |_| {}).is_err());
    assert!(extract_payload_staged(
        Cursor::new(vec![0x28, 0xB5, 0x2F, 0xFD, 0x00, 0x01, 0x02]),
        &dir.path().join("e3"),
        None,
        |_| {},
    )
    .is_err());
    assert!(extract_payload_staged(Cursor::new(b"PK_BAD_ZIP_BYTES".to_vec()), &dir.path().join("e4"), None, |_| {}).is_err());

    // 2. Bomb limits
    assert!(check_extraction_limits(0, 0, 50_001).is_err());
    assert!(check_extraction_limits(4 * 1024 * 1024 * 1024 + 1, 0, 1).is_err());
    assert!(check_extraction_limits(1, 16 * 1024 * 1024 * 1024 + 1, 1).is_err());
    assert!(check_extraction_limits(1024, 1024, 1).is_ok());

    // 3. Real tar.zst containing symlink, hardlink, traversal, reserved Windows name, and a safe file
    let mut tar_bytes = Vec::new();
    {
        let mut builder = tar::Builder::new(&mut tar_bytes);

        let mut sym = tar::Header::new_gnu();
        sym.set_entry_type(tar::EntryType::Symlink);
        sym.set_size(0);
        sym.set_mode(0o777);
        sym.set_link_name("..\\outside.txt").unwrap();
        sym.set_cksum();
        builder.append_data(&mut sym, "bad_symlink", &[][..]).unwrap();

        let mut hard = tar::Header::new_gnu();
        hard.set_entry_type(tar::EntryType::Link);
        hard.set_size(0);
        hard.set_mode(0o644);
        hard.set_link_name("good.txt").unwrap();
        hard.set_cksum();
        builder.append_data(&mut hard, "bad_hardlink", &[][..]).unwrap();

        for bad_name in ["../escape.txt", "sub/../../escape2.txt", "CON", "NUL.txt", "ads.txt:stream"] {
            let payload = b"MALICIOUS";
            let mut h = tar::Header::new_gnu();
            h.set_size(payload.len() as u64);
            h.set_mode(0o644);
            h.set_cksum();
            let _ = builder.append_data(&mut h, bad_name, &payload[..]);
        }

        let ok_data = b"SAFE_TAR_CONTENT";
        let mut h_ok = tar::Header::new_gnu();
        h_ok.set_size(ok_data.len() as u64);
        h_ok.set_mode(0o644);
        h_ok.set_cksum();
        builder.append_data(&mut h_ok, "bin/good.txt", &ok_data[..]).unwrap();
        builder.finish().unwrap();
    }
    let zst_bytes = zstd::stream::encode_all(Cursor::new(tar_bytes), 3).unwrap();
    let tar_target = dir.path().join("tar_target");
    let staged_tar = extract_payload_staged(Cursor::new(zst_bytes), &tar_target, None, |_| {}).unwrap();
    assert_eq!(staged_tar.report.files.len(), 1);
    assert!(tar_target.join("bin/good.txt").exists());
    assert!(!tar_target.join("bad_symlink").exists());
    assert!(!tar_target.join("bad_hardlink").exists());
    assert!(!dir.path().join("escape.txt").exists());
    assert!(!dir.path().join("escape2.txt").exists());
    staged_tar.commit();

    // 4. Real tar.zst rollback restores overwritten existing file and deletes newly added files
    let zst_rollback_target = dir.path().join("tar_rollback");
    fs::create_dir_all(&zst_rollback_target).unwrap();
    fs::write(zst_rollback_target.join("config.txt"), b"ORIGINAL_CONFIG").unwrap();
    let mut tar_rb = Vec::new();
    {
        let mut builder = tar::Builder::new(&mut tar_rb);
        let new_cfg = b"OVERWRITTEN_CONFIG";
        let mut h1 = tar::Header::new_gnu();
        h1.set_size(new_cfg.len() as u64);
        h1.set_mode(0o644);
        h1.set_cksum();
        builder.append_data(&mut h1, "config.txt", &new_cfg[..]).unwrap();

        let extra = b"EXTRA_FILE";
        let mut h2 = tar::Header::new_gnu();
        h2.set_size(extra.len() as u64);
        h2.set_mode(0o644);
        h2.set_cksum();
        builder.append_data(&mut h2, "nested/extra.bin", &extra[..]).unwrap();
        builder.finish().unwrap();
    }
    let zst_rb = zstd::stream::encode_all(Cursor::new(tar_rb), 3).unwrap();
    let staged_rb = extract_payload_staged(Cursor::new(zst_rb), &zst_rollback_target, None, |_| {}).unwrap();
    assert_eq!(fs::read(zst_rollback_target.join("config.txt")).unwrap(), b"OVERWRITTEN_CONFIG");
    staged_rb.rollback();
    assert_eq!(fs::read(zst_rollback_target.join("config.txt")).unwrap(), b"ORIGINAL_CONFIG");
    assert!(!zst_rollback_target.join("nested").exists());

    // 5. Mid-extraction cancellation rolls back cleanly
    let mut zip_buf = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut zip_buf));
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("first.txt", opts).unwrap();
        zw.write_all(b"FIRST").unwrap();
        zw.start_file("second.txt", opts).unwrap();
        zw.write_all(b"SECOND").unwrap();
        zw.finish().unwrap();
    }
    let cancel_target = dir.path().join("cancel_target");
    fs::create_dir_all(&cancel_target).unwrap();
    fs::write(cancel_target.join("first.txt"), b"KEEP_ME").unwrap();
    let cancel_res = extract_payload_staged(Cursor::new(zip_buf), &cancel_target, None, |prog| {
        if prog.stage == "extracting" {
            request_cancel();
        }
    });
    assert!(cancel_res.is_err());
    assert_eq!(fs::read(cancel_target.join("first.txt")).unwrap(), b"KEEP_ME");
    assert!(!cancel_target.join("second.txt").exists());
}

#[test]
fn footer_v3_verification_rejects_forgeries_and_inspects_runtime_pin_records() {
    let dir = TempDir::new("tci-footer-deep");
    let exe_path = dir.path().join("Setup.exe");
    let signing_key = SigningKey::from_bytes(&[11u8; 32]);
    let (original, pubkey) = build_signed_v3_test_exe(&exe_path, &signing_key);

    // Authenticode trailer + decoy V1/V3 magic inside trailer must still locate valid V3 footer
    {
        let signed_path = dir.path().join("Setup-authenticode.exe");
        let mut with_trailer = original.clone();
        with_trailer.extend_from_slice(&[0x30, 0x82, 0x01, 0x00]);
        with_trailer.extend_from_slice(b"TCI_SFX_V3\0\x03\xfe\x20\x26\0");
        with_trailer.extend_from_slice(&[0xaa; 64]);
        fs::write(&signed_path, &with_trailer).unwrap();

        let f = read_footer_from_path(&signed_path).expect("Must skip decoy magic and find valid V3 footer");
        assert_eq!(f.format_version, 3);
        assert!(verify_v3_footer(&signed_path, &f, Some(&pubkey)).is_ok());
        assert!(read_appended_manifest_checked(&signed_path).unwrap().is_some());
        assert!(read_appended_ui_zip(&signed_path).unwrap().is_some());
    }

    let valid_footer = read_footer_from_path(&exe_path).unwrap();

    // All-zero pubkey rejected
    let zero_key_footer = TciFooter { ed25519_pubkey: [0u8; 32], ..valid_footer };
    assert!(verify_v3_footer(&exe_path, &zero_key_footer, None).is_err());

    // Swapped setup_signature vs uninstaller_signature rejected (domain separation)
    let swapped_sig_footer = TciFooter {
        setup_signature: valid_footer.uninstaller_signature,
        ..valid_footer
    };
    assert!(verify_v3_footer(&exe_path, &swapped_sig_footer, Some(&pubkey)).is_err());

    // Truncated runtime stub rejected
    let trunc_path = dir.path().join("Truncated.exe");
    fs::write(&trunc_path, &original[..10]).unwrap();
    assert!(verify_v3_footer(&trunc_path, &valid_footer, Some(&pubkey)).is_err());

    // Runtime pin inspection: compiled binary's own TCI_RUNTIME_PIN_RECORD + conflicting marker check
    let self_info = inspect_runtime_pin_bytes(&TCI_RUNTIME_PIN_RECORD).unwrap();
    assert!(self_info.has_pin_marker);
    assert!(!inspect_runtime_pin_bytes(b"NO_PIN_MARKER_HERE").unwrap().has_pin_marker);

    let mut rec1 = [0u8; TCI_RUNTIME_PIN_RECORD_SIZE];
    rec1[0..16].copy_from_slice(b"TCI_RTPIN_V2\0\x02\xfe\x26");
    rec1[16] = 0x0f;
    rec1[17..49].copy_from_slice(&[0x42u8; 32]);
    rec1[49..81].copy_from_slice(&[0x99u8; 32]);
    rec1[81..97].copy_from_slice(b"\x26\xfe\x02\0END_TCI_PIN2");

    let info1 = inspect_runtime_pin_bytes(&rec1).unwrap();
    assert!(info1.has_pin_marker);
    assert!(info1.is_pinned);
    assert!(info1.requires_pinned_v3);
    assert_eq!(info1.pubkey, Some([0x42u8; 32]));
    assert!(info1.has_pq_pin);
    assert!(info1.requires_hybrid_v4);
    assert_eq!(info1.pq_pubkey_sha256, Some([0x99u8; 32]));

    let mut rec2 = rec1;
    rec2[17] = 0x43;
    let mut conflicting = Vec::new();
    conflicting.extend_from_slice(&rec1);
    conflicting.extend_from_slice(&rec2);
    assert!(inspect_runtime_pin_bytes(&conflicting).is_err());
}

#[cfg(target_os = "windows")]
fn create_ntfs_junction(link_path: &Path, target_path: &Path) -> Result<(), String> {
    let status = std::process::Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &link_path.to_string_lossy(),
            &target_path.to_string_lossy(),
        ])
        .output()
        .map_err(|e| format!("Failed running mklink /J: {}", e))?;
    if !status.status.success() {
        return Err(format!(
            "mklink /J failed: {}",
            String::from_utf8_lossy(&status.stderr)
        ));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[test]
fn safe_fs_blocks_ntfs_junction_escapes_and_concurrent_races() {
    let dir = TempDir::new("tci-fs-races");
    let root = dir.path().join("root");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let victim_outside = outside.join("victim.txt");
    fs::write(&victim_outside, b"DO_NOT_TOUCH").unwrap();

    let _cancel_guard = EXTRACTION_CANCEL_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let junction = root.join("junc");
    create_ntfs_junction(&junction, &outside).expect("create NTFS junction");

    // 1. Reparse / junction detection across all safe_fs primitives & extractor
    assert!(is_reparse_point(&junction));
    assert!(has_reparse_ancestor(&root, &junction.join("victim.txt")));
    assert!(verify_path_contained_no_reparse(&root, &junction).is_err());
    assert!(verify_path_contained_no_reparse(&root, &junction.join("victim.txt")).is_err());
    assert!(safe_create_dir_all(&root, &junction.join("nested")).is_err());
    assert!(safe_create_file(&root, &junction.join("planted.txt")).is_err());
    assert!(safe_open_read(&root, &junction.join("victim.txt")).is_err());
    assert!(safe_remove_file(&root, &junction.join("victim.txt")).is_err());
    assert!(safe_remove_empty_dir(&root, &junction).is_err());
    assert!(lock_verified_executable(&root, &junction.join("victim.txt")).is_err());
    assert!(extract_payload_staged(Cursor::new(Vec::<u8>::new()), &junction, None, |_| {}).is_err());

    // Archive extracting into junction path must fail and never touch `outside`
    let mut zip_buf = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut zip_buf));
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("junc/victim.txt", opts).unwrap();
        zw.write_all(b"PWNED").unwrap();
        zw.finish().unwrap();
    }
    assert!(extract_payload_staged(Cursor::new(zip_buf), &root, None, |_| {}).is_err());
    assert_eq!(fs::read(&victim_outside).unwrap(), b"DO_NOT_TOUCH");
    assert!(!outside.join("planted.txt").exists());

    // 2. Concurrent create_restricted_directory race: exactly 1 winner out of 8 threads
    let race_dir = dir.path().join("restricted_race");
    let barrier = Arc::new(Barrier::new(8));
    let mut handles = Vec::new();
    for _ in 0..8 {
        let b = Arc::clone(&barrier);
        let p = race_dir.clone();
        handles.push(std::thread::spawn(move || {
            b.wait();
            create_restricted_directory(&p, false).is_ok()
        }));
    }
    let winners: usize = handles
        .into_iter()
        .map(|h| h.join().unwrap())
        .filter(|&ok| ok)
        .count();
    assert_eq!(winners, 1, "Exactly one thread must win create_restricted_directory");

    // 3. Concurrent atomic_write_file stress test: readers must never observe torn/partial writes
    let atomic_target = root.join("atomic.bin");
    atomic_write_file(&atomic_target, &vec![0x11u8; 16384]).unwrap();
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut writer_handles = Vec::new();
    for tid in 0..4u8 {
        let p = atomic_target.clone();
        let s = Arc::clone(&stop);
        writer_handles.push(std::thread::spawn(move || {
            let payload = vec![0x20u8 + tid; 16384];
            for _ in 0..25 {
                if s.load(std::sync::atomic::Ordering::Relaxed) {
                    break;
                }
                let _ = atomic_write_file(&p, &payload);
            }
        }));
    }
    for _ in 0..60 {
        if let Ok(bytes) = fs::read(&atomic_target) {
            assert_eq!(bytes.len(), 16384);
            let first = bytes[0];
            assert!(bytes.iter().all(|&b| b == first), "Observed torn atomic_write_file read");
        }
    }
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    for h in writer_handles {
        h.join().unwrap();
    }

    // 4. Concurrent junction-swap race while safe_create_file / safe_remove_file run
    let swap_root = dir.path().join("swap_root");
    let swap_outside = dir.path().join("swap_outside");
    fs::create_dir_all(&swap_root).unwrap();
    fs::create_dir_all(&swap_outside).unwrap();
    fs::write(swap_outside.join("keep.txt"), b"SAFE").unwrap();
    let swap_sub = swap_root.join("sub");
    fs::create_dir_all(&swap_sub).unwrap();

    let race_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let s_sub = swap_sub.clone();
    let s_out = swap_outside.clone();
    let r_stop = Arc::clone(&race_stop);
    let swapper = std::thread::spawn(move || {
        for i in 0..40 {
            if r_stop.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            let _ = fs::remove_dir(&s_sub);
            if i % 2 == 0 {
                let _ = create_ntfs_junction(&s_sub, &s_out);
            } else {
                let _ = fs::create_dir(&s_sub);
            }
            std::thread::yield_now();
        }
    });

    for _ in 0..80 {
        let _ = safe_create_file(&swap_root, &swap_sub.join("race.txt"));
        let _ = safe_remove_file(&swap_root, &swap_sub.join("keep.txt"));
    }
    race_stop.store(true, std::sync::atomic::Ordering::Relaxed);
    swapper.join().unwrap();
    assert_eq!(fs::read(swap_outside.join("keep.txt")).unwrap(), b"SAFE");
    assert!(!swap_outside.join("race.txt").exists());
}

#[test]
fn unified_transaction_rolls_back_hooks_backups_registry_and_drop() {
    let _dry_guard = DRY_RUN_ENV_LOCK.lock().unwrap();
    let prev_dry = std::env::var_os("TCI_DRY_RUN");
    std::env::set_var("TCI_DRY_RUN", "1");

    let dir = TempDir::new("tci-unified-tx");
    let target = dir.path().join("AppRoot");
    fs::create_dir_all(&target).unwrap();

    // Pre-existing files that will be modified across pre_install -> extraction -> post_install
    fs::write(target.join("shared.txt"), b"V1_ORIGINAL").unwrap();
    fs::write(target.join("pre_src.txt"), b"PRE_CONTENT").unwrap();
    fs::write(target.join("post_src.txt"), b"POST_CONTENT").unwrap();
    fs::write(target.join("uninstall.exe"), b"OLD_UNINST").unwrap();

    #[cfg(target_os = "windows")]
    let reg_subkey_existing = format!(r"Software\TciTxTestExisting_{}", std::process::id());
    #[cfg(target_os = "windows")]
    let reg_subkey_new = format!(r"Software\TciTxTestNew_{}", std::process::id());
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let sandbox_existing = format!(r"Software\tci-sandbox\TciTxTestExisting_{}", std::process::id());
        let _ = hkcu.delete_subkey_all(&sandbox_existing);
        let (k, _) = hkcu.create_subkey(&sandbox_existing).unwrap();
        k.set_value("Setting", &"BEFORE_VAL").unwrap();
        let _ = hkcu.delete_subkey_all(format!(r"Software\tci-sandbox\TciTxTestNew_{}", std::process::id()));
    }

    // Note: Keep consistent lock order if acquiring multiple mutexes
    let _cancel_guard = EXTRACTION_CANCEL_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    // Build an extraction ZIP that overwrites `shared.txt` and adds `app.exe`
    let mut zip_buf = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut zip_buf));
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("shared.txt", opts).unwrap();
        zw.write_all(b"V2_EXTRACTED").unwrap();
        zw.start_file("app.exe", opts).unwrap();
        zw.write_all(b"APP_EXE_V2").unwrap();
        zw.finish().unwrap();
    }

    let mut tx = InstallTransaction::begin(
        target.clone(),
        "com.tx.test".to_string(),
        "TxTestApp".to_string(),
        "app.exe".to_string(),
        "perUser".to_string(),
        vec![],
        vec![],
    );

    // 1. Pre-install hooks: overwrite `shared.txt`, create `hooks/pre.txt`, write existing & new registry keys
    let pre_hooks = vec![
        HookAction::CopyFile {
            from: "pre_src.txt".to_string(),
            to: "shared.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        },
        HookAction::CopyFile {
            from: "pre_src.txt".to_string(),
            to: "hooks/pre.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        },
        #[cfg(target_os = "windows")]
        HookAction::WriteRegistry {
            hive: "HKCU".to_string(),
            key: reg_subkey_existing.clone(),
            name: "Setting".to_string(),
            value: "AFTER_VAL".to_string(),
            on_error: HookErrorPolicy::Required,
        },
        #[cfg(target_os = "windows")]
        HookAction::WriteRegistry {
            hive: "HKCU".to_string(),
            key: reg_subkey_new.clone(),
            name: "CreatedByHook".to_string(),
            value: "1".to_string(),
            on_error: HookErrorPolicy::Required,
        },
    ];
    run_declarative_hooks_in_tx(&pre_hooks, &target, &mut tx).expect("pre_install hooks succeed");
    assert_eq!(fs::read(target.join("shared.txt")).unwrap(), b"PRE_CONTENT");
    assert!(target.join("hooks/pre.txt").exists());

    // 2. Staged extraction
    let staged = extract_payload_staged(Cursor::new(zip_buf), &target, None, |_| {}).unwrap();
    tx.attach_staged_extraction(staged);
    assert_eq!(fs::read(target.join("shared.txt")).unwrap(), b"V2_EXTRACTED");

    // 3. Auxiliary file backup (`uninstall.exe`)
    tx.backup_or_track_file(&target.join("uninstall.exe")).unwrap();
    fs::write(target.join("uninstall.exe"), b"NEW_UNINST").unwrap();

    // 4. Post-install hooks: overwrite `shared.txt` again, then fail on missing source
    let post_hooks = vec![
        HookAction::CopyFile {
            from: "post_src.txt".to_string(),
            to: "shared.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        },
        HookAction::CopyFile {
            from: "does_not_exist.txt".to_string(),
            to: "never_created.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        },
    ];
    assert!(run_declarative_hooks_in_tx(&post_hooks, &target, &mut tx).is_err());

    // Roll back entire transaction -> must restore V1_ORIGINAL, OLD_UNINST, BEFORE_VAL, and delete created files/dirs
    tx.rollback();

    assert_eq!(fs::read(target.join("shared.txt")).unwrap(), b"V1_ORIGINAL");
    assert_eq!(fs::read(target.join("uninstall.exe")).unwrap(), b"OLD_UNINST");
    assert!(!target.join("app.exe").exists());
    assert!(!target.join("hooks/pre.txt").exists());
    assert!(!target.join("hooks").exists());
    assert!(!target.join(".tci-tx-backup").exists());
    assert!(!target.join(".tci-backup").exists());

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let sandbox_existing = format!(r"Software\tci-sandbox\TciTxTestExisting_{}", std::process::id());
        let k = hkcu.open_subkey(&sandbox_existing).expect("existing key must remain");
        let val: String = k.get_value("Setting").unwrap();
        assert_eq!(val, "BEFORE_VAL");
        let _ = hkcu.delete_subkey_all(&sandbox_existing);

        let sandbox_new = format!(r"Software\tci-sandbox\TciTxTestNew_{}", std::process::id());
        assert!(hkcu.open_subkey(&sandbox_new).is_err(), "new hook registry key must be deleted");
    }

    // Also test implicit Drop rollback when `commit()` is not called
    {
        let mut drop_tx = InstallTransaction::begin(
            target.clone(),
            "com.tx.drop".to_string(),
            "DropApp".to_string(),
            "app.exe".to_string(),
            "perUser".to_string(),
            vec![],
            vec![],
        );
        let drop_hooks = vec![HookAction::CopyFile {
            from: "pre_src.txt".to_string(),
            to: "shared.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        }];
        run_declarative_hooks_in_tx(&drop_hooks, &target, &mut drop_tx).unwrap();
        assert_eq!(fs::read(target.join("shared.txt")).unwrap(), b"PRE_CONTENT");
        // drop_tx dropped without commit()
    }
    assert_eq!(fs::read(target.join("shared.txt")).unwrap(), b"V1_ORIGINAL");

    // Standalone `run_declarative_hooks` rollback on error restores pre-existing overwritten file
    let failing_hooks = vec![
        HookAction::CopyFile {
            from: "pre_src.txt".to_string(),
            to: "shared.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        },
        HookAction::CopyFile {
            from: "missing.txt".to_string(),
            to: "other.txt".to_string(),
            on_error: HookErrorPolicy::Required,
        },
    ];
    assert!(run_declarative_hooks(&failing_hooks, &target).is_err());
    assert_eq!(fs::read(target.join("shared.txt")).unwrap(), b"V1_ORIGINAL");

    match prev_dry {
        Some(v) => std::env::set_var("TCI_DRY_RUN", v),
        None => std::env::remove_var("TCI_DRY_RUN"),
    }
}

#[test]
#[allow(deprecated)]
fn process_termination_api_requires_verified_install_dir() {
    use tauri_custom_installer_core::process::close_running_app_processes;
    let err = close_running_app_processes("app.exe", None).unwrap_err();
    assert!(err.starts_with("UNVERIFIED_TARGET:"));
    assert!(close_running_app_processes_strict(
        "app.exe",
        Path::new("C:\\nonexistent_tci_proc_dir_98765"),
    )
    .is_ok());
}

#[test]
fn sfx_v4_hybrid_ed25519_mldsa65_verification_uninstaller_and_negative_tests() {
    let dir = TempDir::new("tci-sfx-v4-hybrid");
    let exe_path = dir.path().join("HybridSetup.exe");

    let ed_key = SigningKey::from_bytes(&[0x19u8; 32]);
    let ed_pub = ed_key.verifying_key().to_bytes();

    // Deterministic FIPS 204 ML-DSA-65 seed KAT matching @noble/post-quantum ml_dsa65
    let pq_seed: [u8; 32] = [0x42u8; 32];
    let ml_sk = MlDsaSigningKey::<MlDsa65>::from_seed(&pq_seed.into());
    let ml_vk_bytes = ml_sk.verifying_key().encode().as_slice().to_vec();
    assert_eq!(ml_vk_bytes.len(), ML_DSA_65_PUBKEY_BYTES);
    let pq_sha: [u8; 32] = Sha256::digest(&ml_vk_bytes).into();
    let expected_kat_hex = "2f40048b7202cf1d33e0af88f0695e076d00fea5be3d201d667021afe09c23c1";
    let actual_kat_hex: String = pq_sha.iter().map(|b| format!("{:02x}", b)).collect();
    assert_eq!(actual_kat_hex, expected_kat_hex);

    let runtime = b"MZ_TEST_HYBRID_V4_RUNTIME_STUB_0123456789ABCDEF".to_vec();
    let ui_plain = b"PK_HYBRID_V4_UI_ARCHIVE".to_vec();
    let payload = b"ZSTD_HYBRID_V4_PAYLOAD_DATA".to_vec();
    let manifest_json = serde_json::to_vec(&serde_json::json!({
        "appName": "HybridPQApp",
        "appId": "com.hybrid.pq",
        "version": "1.0.0",
        "publisher": "PQ Corp",
        "executableName": "hybrid.exe"
    }))
    .unwrap();

    let runtime_sha: [u8; 32] = Sha256::digest(&runtime).into();
    let ui_sha: [u8; 32] = Sha256::digest(&ui_plain).into();
    let payload_sha: [u8; 32] = Sha256::digest(&payload).into();
    let manifest_sha: [u8; 32] = Sha256::digest(&manifest_json).into();

    let runtime_size = runtime.len() as u64;
    let mut ui_armored = ui_plain;
    transform_armor_v3_bytes(
        &mut ui_armored,
        &manifest_sha,
        &ui_sha,
        runtime_size,
        ARMOR_SECTION_UI,
    );
    let mut manifest_armored = manifest_json;
    transform_armor_v3_bytes(
        &mut manifest_armored,
        &manifest_sha,
        &ui_sha,
        runtime_size,
        ARMOR_SECTION_MANIFEST,
    );

    let ui_offset = runtime_size;
    let ui_size = ui_armored.len() as u64;
    let payload_offset = ui_offset + ui_size;
    let payload_size = payload.len() as u64;
    let manifest_offset = payload_offset + payload_size;
    let manifest_size = manifest_armored.len() as u64;
    let sigblock_offset = manifest_offset + manifest_size;

    let dummy_sigblock = encode_v4_sigblock(&[
        V4SigEntry {
            alg_id: SIG_ALG_ED25519,
            pubkey: ed_pub.to_vec(),
            setup_signature: vec![0u8; 64],
            uninstaller_signature: vec![0u8; 64],
        },
        V4SigEntry {
            alg_id: SIG_ALG_ML_DSA_65,
            pubkey: ml_vk_bytes.clone(),
            setup_signature: vec![0u8; ML_DSA_65_SIG_BYTES],
            uninstaller_signature: vec![0u8; ML_DSA_65_SIG_BYTES],
        },
    ])
    .unwrap();
    let sigblock_size = dummy_sigblock.len() as u64;

    let pubkeys = [
        (SIG_ALG_ED25519, ed_pub.as_slice()),
        (SIG_ALG_ML_DSA_65, ml_vk_bytes.as_slice()),
    ];

    let setup_msg = build_v4_signing_message(
        SFX_V4_DOMAIN_SETUP,
        runtime_size,
        &runtime_sha,
        ui_offset,
        ui_size,
        &ui_sha,
        payload_offset,
        payload_size,
        &payload_sha,
        manifest_offset,
        manifest_size,
        &manifest_sha,
        sigblock_offset,
        sigblock_size,
        &pubkeys,
    );
    let uninst_msg = build_v4_signing_message(
        SFX_V4_DOMAIN_UNINSTALLER,
        runtime_size,
        &runtime_sha,
        ui_offset,
        ui_size,
        &ui_sha,
        ui_offset + ui_size,
        0,
        &[0u8; 32],
        ui_offset + ui_size,
        manifest_size,
        &manifest_sha,
        ui_offset + ui_size + manifest_size,
        sigblock_size,
        &pubkeys,
    );

    let ed_setup_sig = ed_key.sign(&setup_msg).to_bytes().to_vec();
    let ed_uninst_sig = ed_key.sign(&uninst_msg).to_bytes().to_vec();
    let pq_setup_sig = ml_sk
        .expanded_key()
        .sign_deterministic(&setup_msg, &[])
        .unwrap()
        .encode()
        .as_slice()
        .to_vec();
    let pq_uninst_sig = ml_sk
        .expanded_key()
        .sign_deterministic(&uninst_msg, &[])
        .unwrap()
        .encode()
        .as_slice()
        .to_vec();
    assert_eq!(pq_setup_sig.len(), ML_DSA_65_SIG_BYTES);

    let sigblock = encode_v4_sigblock(&[
        V4SigEntry {
            alg_id: SIG_ALG_ED25519,
            pubkey: ed_pub.to_vec(),
            setup_signature: ed_setup_sig,
            uninstaller_signature: ed_uninst_sig,
        },
        V4SigEntry {
            alg_id: SIG_ALG_ML_DSA_65,
            pubkey: ml_vk_bytes.clone(),
            setup_signature: pq_setup_sig,
            uninstaller_signature: pq_uninst_sig,
        },
    ])
    .unwrap();
    assert_eq!(sigblock.len() as u64, sigblock_size);

    let footer = TciFooter {
        runtime_size,
        ui_offset,
        ui_size,
        payload_offset,
        payload_size,
        manifest_offset,
        manifest_size,
        sigblock_offset,
        sigblock_size,
        payload_sha256: payload_sha,
        ui_sha256: ui_sha,
        manifest_sha256: manifest_sha,
        runtime_sha256: runtime_sha,
        format_version: 4,
        is_v2_armored: true,
        ..Default::default()
    };

    let mut exe_bytes = Vec::new();
    exe_bytes.extend_from_slice(&runtime);
    exe_bytes.extend_from_slice(&ui_armored);
    exe_bytes.extend_from_slice(&payload);
    exe_bytes.extend_from_slice(&manifest_armored);
    exe_bytes.extend_from_slice(&sigblock);
    exe_bytes.extend_from_slice(&footer.to_v4_bytes());
    fs::write(&exe_path, &exe_bytes).unwrap();

    // Positive verification
    let read_back = read_footer_from_path(&exe_path).expect("must read V4 footer");
    assert_eq!(read_back.format_version, 4);
    assert!(verify_v4_footer(&exe_path, &read_back, Some(&ed_pub), Some(&pq_sha)).is_ok());
    assert!(read_appended_manifest_checked(&exe_path).unwrap().is_some());
    assert!(read_appended_ui_zip(&exe_path).unwrap().is_some());

    // Authenticode trailer + decoy V4 magic coexistence
    let auth_path = dir.path().join("HybridSetup-auth.exe");
    let mut with_auth = exe_bytes.clone();
    with_auth.extend_from_slice(&[0x30, 0x82, 0x01, 0x00]);
    with_auth.extend_from_slice(b"TCI_SFX_V4\0\x04\xfe\x20\x26\0");
    with_auth.extend_from_slice(&[0x55; 96]);
    fs::write(&auth_path, &with_auth).unwrap();
    let auth_footer = read_footer_from_path(&auth_path).expect("must skip decoy V4 magic");
    assert_eq!(auth_footer.format_version, 4);
    assert!(verify_v4_footer(&auth_path, &auth_footer, Some(&ed_pub), Some(&pq_sha)).is_ok());

    // Stripped uninstaller carries both Ed25519 + ML-DSA-65 signatures & verifies under UNINST domain
    let uninst_path = dir.path().join("uninstall.exe");
    write_stripped_uninstaller(&exe_path, &uninst_path).unwrap();
    let uninst_footer = read_footer_from_path(&uninst_path).expect("uninstaller must have V4 footer");
    assert_eq!(uninst_footer.format_version, 4);
    assert_eq!(uninst_footer.payload_size, 0);
    assert!(verify_v4_footer(&uninst_path, &uninst_footer, Some(&ed_pub), Some(&pq_sha)).is_ok());

    // Negative: Flip 1 byte in ML-DSA-65 setup signature (Ed25519 remains valid) -> MUST FAIL (AND)
    let pq_tamper_path = dir.path().join("HybridSetup-pq-tamper.exe");
    let mut pq_tamper = exe_bytes.clone();
    let pq_sig_byte_offset = (sigblock_offset as usize) + sigblock.len() - ML_DSA_65_SIG_BYTES - 500;
    pq_tamper[pq_sig_byte_offset] ^= 0x01;
    fs::write(&pq_tamper_path, &pq_tamper).unwrap();
    let pq_tamper_footer = read_footer_from_path(&pq_tamper_path).unwrap();
    assert!(verify_v4_footer(&pq_tamper_path, &pq_tamper_footer, Some(&ed_pub), Some(&pq_sha)).is_err());

    // Negative: Flip 1 byte in Ed25519 setup signature (ML-DSA-65 remains valid) -> MUST FAIL (AND)
    let ed_tamper_path = dir.path().join("HybridSetup-ed-tamper.exe");
    let mut ed_tamper = exe_bytes.clone();
    // Ed25519 entry starts at sigblock_offset + 10 (magic+count) + 7 (hdr) + 32 (pubkey)
    let ed_sig_byte_offset = (sigblock_offset as usize) + 10 + 7 + 32 + 4;
    ed_tamper[ed_sig_byte_offset] ^= 0x01;
    fs::write(&ed_tamper_path, &ed_tamper).unwrap();
    let ed_tamper_footer = read_footer_from_path(&ed_tamper_path).unwrap();
    assert!(verify_v4_footer(&ed_tamper_path, &ed_tamper_footer, Some(&ed_pub), Some(&pq_sha)).is_err());

    // Negative: Wrong PQ pubkey SHA-256 pin -> MUST FAIL
    let wrong_pq_pin = [0xAAu8; 32];
    assert!(verify_v4_footer(&exe_path, &read_back, Some(&ed_pub), Some(&wrong_pq_pin)).is_err());

    // Negative: Sigblock bounds and malformed TLV rejections
    let single_entry_len = 10 + 7 + 32 + 64 + 64;
    assert!(parse_v4_sigblock(&sigblock[..single_entry_len]).is_err());
    let mut wrong_count = sigblock[..single_entry_len].to_vec();
    wrong_count[8..10].copy_from_slice(&1u16.to_le_bytes());
    assert!(parse_v4_sigblock(&wrong_count).is_err());
    let mut with_trailing = sigblock.clone();
    with_trailing.push(0x00);
    assert!(parse_v4_sigblock(&with_trailing).is_err());
    assert!(parse_v4_sigblock(&vec![0u8; (MAX_SIGBLOCK_BYTES as usize) + 1]).is_err());

    // Downgrade protection: V3 footer rejected when require_hybrid = true
    let mut v3_footer = TciFooter {
        format_version: 3,
        ..Default::default()
    };
    v3_footer.payload_size = 100;
    assert!(enforce_footer_policy_with_hybrid(&v3_footer, true, true).is_err());
    assert!(enforce_footer_policy_with_hybrid(&read_back, true, true).is_ok());

    // Cross-verify footer size constant matches to_v4_bytes()
    assert_eq!(footer.to_v4_bytes().len(), TCI_FOOTER_SIZE_V4);
}

#[test]
fn sanitizer_and_hook_registry_namespace_hardening() {
    // B-6: `.tci` ownership/manifest paths and backup directories rejected, `.tci/certs/<file>` preserved
    assert!(sanitize_archive_entry_path(".tci/manifest.json").is_none());
    assert!(sanitize_archive_entry_path(".TCI\\MANIFEST.JSON").is_none());
    assert!(sanitize_archive_entry_path(".tci/onboarding.json").is_none());
    assert!(sanitize_archive_entry_path(".tci-backup/old.exe").is_none());
    assert!(sanitize_archive_entry_path("sub/.tci-tx-backup/item.dll").is_none());
    assert!(sanitize_archive_entry_path(".tci/certs/nested/ca.cer").is_none());
    assert!(sanitize_archive_entry_path(".tci/certs/0-root.cer").is_some());
    assert!(sanitize_archive_entry_path("my-app.exe").is_some());

    // B-7: Registry hook vendor-namespace allow-list
    assert!(!is_allowed_hook_registry_key(
        r"software\wow6432node\microsoft\windows nt\currentversion\image file execution options\app.exe"
    ));
    assert!(!is_allowed_hook_registry_key(
        r"software\classes\*\shell\open\command"
    ));
    assert!(!is_allowed_hook_registry_key(
        r"software\classes\ms-settings\shell\open\command"
    ));
    assert!(!is_allowed_hook_registry_key(r"software\policies\acme\app"));
    assert!(!is_allowed_hook_registry_key(
        r"software\clients\startmenuinternet\foo"
    ));
    assert!(!is_allowed_hook_registry_key(r"software\tci-sandbox\evil"));
    assert!(!is_allowed_hook_registry_key(r"software\wow6432node"));
    assert!(is_allowed_hook_registry_key(r"software\acmecorp"));
    assert!(is_allowed_hook_registry_key(r"software\acmecorp\myapp"));
    assert!(is_allowed_hook_registry_key(
        r"software\wow6432node\acmecorp\myapp\settings"
    ));
}

#[test]
fn archive_trailing_dots_spaces_case_collisions_and_ratio_bombs_rejected() {
    let _cancel_guard = EXTRACTION_CANCEL_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = TempDir::new("tci-audit-remediation");

    // 1. Windows trailing dots, trailing spaces, and ASCII control characters
    assert!(sanitize_archive_entry_path(".tci./manifest.json").is_none());
    assert!(sanitize_archive_entry_path(".tci /manifest.json").is_none());
    assert!(sanitize_archive_entry_path("bin/app.exe.").is_none());
    assert!(sanitize_archive_entry_path("bin/app.exe ").is_none());
    assert!(sanitize_archive_entry_path("bin/bad\x07.txt").is_none());
    assert!(sanitize_archive_entry_path("bin/bad\x7f.txt").is_none());
    assert!(sanitize_archive_entry_path(".tci/certs/corp-root.cer").is_some());
    assert!(sanitize_archive_entry_path("sub/app.v1.2.dll").is_some());

    // 2. Duplicate / case-colliding entries in ZIP fail hard and roll back cleanly
    let mut zip_collide = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut zip_collide));
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("App.exe", opts).unwrap();
        zw.write_all(b"FIRST").unwrap();
        zw.start_file("app.exe", opts).unwrap();
        zw.write_all(b"SECOND").unwrap();
        zw.finish().unwrap();
    }
    let zip_collide_dir = dir.path().join("zip_collide");
    let err_zip = extract_payload_staged(Cursor::new(zip_collide), &zip_collide_dir, None, |_| {})
        .err()
        .expect("Case-colliding ZIP entries must fail");
    assert!(err_zip.contains("duplicate or case-colliding"));
    assert!(!zip_collide_dir.join("App.exe").exists());
    assert!(!zip_collide_dir.join("app.exe").exists());

    // 3. Duplicate / case-colliding entries in TAR.ZST fail hard and roll back cleanly
    let mut tar_collide = Vec::new();
    {
        let mut builder = tar::Builder::new(&mut tar_collide);
        let p1 = b"CFG_A";
        let mut h1 = tar::Header::new_gnu();
        h1.set_size(p1.len() as u64);
        h1.set_mode(0o644);
        h1.set_cksum();
        builder
            .append_data(&mut h1, "Config/Settings.json", &p1[..])
            .unwrap();

        let p2 = b"CFG_B";
        let mut h2 = tar::Header::new_gnu();
        h2.set_size(p2.len() as u64);
        h2.set_mode(0o644);
        h2.set_cksum();
        builder
            .append_data(&mut h2, "config/settings.json", &p2[..])
            .unwrap();
        builder.finish().unwrap();
    }
    let zst_collide = zstd::stream::encode_all(Cursor::new(tar_collide), 3).unwrap();
    let tar_collide_dir = dir.path().join("tar_collide");
    let err_tar = extract_payload_staged(Cursor::new(zst_collide), &tar_collide_dir, None, |_| {})
        .err()
        .expect("Case-colliding TAR entries must fail");
    assert!(err_tar.contains("duplicate or case-colliding"));
    assert!(!tar_collide_dir.join("Config").exists());

    // 4. Compression ratio bomb guard (unit + real compressed ZIP)
    assert!(check_compression_ratio(100, 2_000_000).is_err());
    assert!(check_compression_ratio(0, 2_000_000).is_err());
    assert!(check_compression_ratio(500_000, 2_000_000).is_ok());

    let mut bomb_zip = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut bomb_zip));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(9));
        zw.start_file("bomb.bin", opts).unwrap();
        zw.write_all(&vec![0u8; 2 * 1024 * 1024]).unwrap();
        zw.finish().unwrap();
    }
    let bomb_dir = dir.path().join("bomb_zip");
    let err_bomb = extract_payload_staged(Cursor::new(bomb_zip), &bomb_dir, None, |_| {})
        .err()
        .expect("High compression ratio ZIP bomb must be rejected");
    assert!(err_bomb.contains("compression ratio"));
    assert!(!bomb_dir.join("bomb.bin").exists());
}

#[test]
fn rollback_report_is_clean_and_ipc_bounds_enforced() {
    let dir = TempDir::new("tci-rollback-bounds");
    let target = dir.path().join("target_app");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("keep.txt"), b"OLD_DATA").unwrap();

    // Clean transaction rollback leaves backup dirs deleted and returns clean RollbackReport
    let mut tx = InstallTransaction::begin(
        target.clone(),
        "com.test.rollback".to_string(),
        "Rollback Test".to_string(),
        "app.exe".to_string(),
        "perUser".to_string(),
        Vec::new(),
        Vec::new(),
    );
    let keep = target.join("keep.txt");
    tx.backup_or_track_file(&keep).unwrap();
    fs::write(&keep, b"NEW_DATA").unwrap();
    let rb = tx.rollback();
    assert!(rb.is_clean(), "Expected clean rollback, got: {:?}", rb.failures);
    assert_eq!(fs::read(&keep).unwrap(), b"OLD_DATA");
    assert!(!target.join(".tci-tx-backup").exists());

    // IPC InstallOptions bounds enforcement
    let valid_opts = InstallOptions {
        app_name: "Demo".to_string(),
        app_id: "com.demo".to_string(),
        app_version: "1.0.0".to_string(),
        publisher: "Pub".to_string(),
        executable_name: "demo.exe".to_string(),
        install_dir: target.to_string_lossy().to_string(),
        install_scope: None,
        create_desktop_shortcut: true,
        create_start_menu_shortcut: true,
        auto_launch_on_startup: false,
        launch_after_install: true,
        add_to_path: None,
        selected_components: Some(vec!["core".to_string()]),
        onboarding_data: Some(serde_json::json!({ "theme": "dark" })),
    };
    assert!(validate_install_options_bounds(&valid_opts).is_ok());

    let mut bad_dir = valid_opts.clone();
    bad_dir.install_dir = "C:\\".repeat(400);
    assert!(validate_install_options_bounds(&bad_dir).is_err());

    let mut bad_ctrl = valid_opts.clone();
    bad_ctrl.install_dir = "C:\\Apps\\Demo\x00Evil".to_string();
    assert!(validate_install_options_bounds(&bad_ctrl).is_err());

    let mut bad_comps = valid_opts.clone();
    bad_comps.selected_components = Some((0..65).map(|i| format!("c{}", i)).collect());
    assert!(validate_install_options_bounds(&bad_comps).is_err());

    let mut bad_onboarding = valid_opts;
    bad_onboarding.onboarding_data = Some(serde_json::json!({ "blob": "a".repeat(70_000) }));
    assert!(validate_install_options_bounds(&bad_onboarding).is_err());
}

fn make_minimal_pe32plus_runtime(size: usize) -> (Vec<u8>, usize, usize) {
    assert!(size >= 512);
    let mut pe = vec![0u8; size];
    pe[0..2].copy_from_slice(b"MZ");
    let e_lfanew: usize = 0x80;
    pe[60..64].copy_from_slice(&(e_lfanew as u32).to_le_bytes());
    pe[e_lfanew..e_lfanew + 4].copy_from_slice(b"PE\0\0");
    let coff = e_lfanew + 4;
    let opt = coff + 20;
    let size_of_opt: u16 = 240;
    pe[coff + 16..coff + 18].copy_from_slice(&size_of_opt.to_le_bytes());
    // PE32+ magic 0x020B
    pe[opt..opt + 2].copy_from_slice(&0x020Bu16.to_le_bytes());
    let checksum_off = opt + 64;
    let num_rva_off = opt + 108;
    let sec_dir_off = opt + 144;
    pe[num_rva_off..num_rva_off + 4].copy_from_slice(&16u32.to_le_bytes());
    (pe, checksum_off, sec_dir_off)
}

#[test]
fn sfx_v3_and_v4_pe_authenticode_coexistence_and_slack_space_rejection() {
    let dir = TempDir::new("tci-pe-auth");
    let (runtime, checksum_off, sec_dir_off) = make_minimal_pe32plus_runtime(512);
    let ui_plain = b"PK_TEST_PE_UI".to_vec();
    let payload = b"ZSTD_TEST_PE_PAYLOAD".to_vec();
    let manifest_json = serde_json::to_vec(&serde_json::json!({
        "appName": "PeAuthApp",
        "appId": "com.audit.peauth",
        "version": "0.4.2",
        "publisher": "Audit Corp",
        "executableName": "peauth.exe"
    }))
    .unwrap();

    let runtime_sha: [u8; 32] = Sha256::digest(&runtime).into();
    let ui_sha: [u8; 32] = Sha256::digest(&ui_plain).into();
    let payload_sha: [u8; 32] = Sha256::digest(&payload).into();
    let manifest_sha: [u8; 32] = Sha256::digest(&manifest_json).into();
    let runtime_size = runtime.len() as u64;

    let mut ui_armored = ui_plain;
    transform_armor_v3_bytes(
        &mut ui_armored,
        &manifest_sha,
        &ui_sha,
        runtime_size,
        ARMOR_SECTION_UI,
    );
    let mut manifest_armored = manifest_json;
    transform_armor_v3_bytes(
        &mut manifest_armored,
        &manifest_sha,
        &ui_sha,
        runtime_size,
        ARMOR_SECTION_MANIFEST,
    );

    let ui_offset = runtime_size;
    let ui_size = ui_armored.len() as u64;
    let payload_offset = ui_offset + ui_size;
    let payload_size = payload.len() as u64;
    let manifest_offset = payload_offset + payload_size;
    let manifest_size = manifest_armored.len() as u64;

    // 1. Test V4 Hybrid + Authenticode CheckSum/SecurityDir mutation + zero pad + WIN_CERTIFICATE
    let ed_sk = SigningKey::from_bytes(&[11u8; 32]);
    let ed_pk = ed_sk.verifying_key().to_bytes();
    let pq_sk = MlDsaSigningKey::<MlDsa65>::from_seed(&[22u8; 32].into());
    let pq_pk_bytes = pq_sk.verifying_key().encode().as_slice().to_vec();
    let pq_sha: [u8; 32] = Sha256::digest(&pq_pk_bytes).into();

    let sigblock_offset = manifest_offset + manifest_size;
    let sigblock_size =
        (10 + (7 + 32 + 64 + 64) + (7 + ML_DSA_65_PUBKEY_BYTES + 2 * ML_DSA_65_SIG_BYTES)) as u64;
    let pubkeys = [
        (SIG_ALG_ED25519, ed_pk.as_slice()),
        (SIG_ALG_ML_DSA_65, pq_pk_bytes.as_slice()),
    ];
    let setup_msg = build_v4_signing_message(
        SFX_V4_DOMAIN_SETUP,
        runtime_size,
        &runtime_sha,
        ui_offset,
        ui_size,
        &ui_sha,
        payload_offset,
        payload_size,
        &payload_sha,
        manifest_offset,
        manifest_size,
        &manifest_sha,
        sigblock_offset,
        sigblock_size,
        &pubkeys,
    );
    let stripped_manifest_offset = ui_offset + ui_size;
    let stripped_sigblock_offset = stripped_manifest_offset + manifest_size;
    let uninst_msg = build_v4_signing_message(
        SFX_V4_DOMAIN_UNINSTALLER,
        runtime_size,
        &runtime_sha,
        ui_offset,
        ui_size,
        &ui_sha,
        stripped_manifest_offset,
        0,
        &[0u8; 32],
        stripped_manifest_offset,
        manifest_size,
        &manifest_sha,
        stripped_sigblock_offset,
        sigblock_size,
        &pubkeys,
    );

    let sigblock = encode_v4_sigblock(&[
        V4SigEntry {
            alg_id: SIG_ALG_ED25519,
            pubkey: ed_pk.to_vec(),
            setup_signature: ed_sk.sign(&setup_msg).to_bytes().to_vec(),
            uninstaller_signature: ed_sk.sign(&uninst_msg).to_bytes().to_vec(),
        },
        V4SigEntry {
            alg_id: SIG_ALG_ML_DSA_65,
            pubkey: pq_pk_bytes,
            setup_signature: pq_sk.sign(&setup_msg).encode().as_slice().to_vec(),
            uninstaller_signature: pq_sk.sign(&uninst_msg).encode().as_slice().to_vec(),
        },
    ])
    .unwrap();

    let v4_footer = TciFooter {
        runtime_size,
        ui_offset,
        ui_size,
        payload_offset,
        payload_size,
        manifest_offset,
        manifest_size,
        sigblock_offset,
        sigblock_size,
        payload_sha256: payload_sha,
        ui_sha256: ui_sha,
        manifest_sha256: manifest_sha,
        runtime_sha256: runtime_sha,
        format_version: 4,
        is_v2_armored: true,
        ..Default::default()
    };

    let mut base_v4 = Vec::new();
    base_v4.extend_from_slice(&runtime);
    base_v4.extend_from_slice(&ui_armored);
    base_v4.extend_from_slice(&payload);
    base_v4.extend_from_slice(&manifest_armored);
    base_v4.extend_from_slice(&sigblock);
    base_v4.extend_from_slice(&v4_footer.to_v4_bytes());

    // Simulate `signtool` Authenticode signing: CheckSum + 8-byte alignment zero pad + WIN_CERTIFICATE
    let mut signed_v4 = base_v4.clone();
    let footer_end = signed_v4.len();
    let pad_len = (8 - (footer_end % 8)) % 8;
    signed_v4.resize(footer_end + pad_len, 0);
    let cert_off = signed_v4.len() as u32;
    let mut win_cert = vec![0u8; 32];
    win_cert[0..4].copy_from_slice(&32u32.to_le_bytes()); // dwLength
    win_cert[4..6].copy_from_slice(&0x0200u16.to_le_bytes()); // wRevision
    win_cert[6..8].copy_from_slice(&0x0002u16.to_le_bytes()); // WIN_CERT_TYPE_PKCS_SIGNED_DATA
    signed_v4.extend_from_slice(&win_cert);
    signed_v4[checksum_off..checksum_off + 4].copy_from_slice(&0xDEADBEEFu32.to_le_bytes());
    signed_v4[sec_dir_off..sec_dir_off + 4].copy_from_slice(&cert_off.to_le_bytes());
    signed_v4[sec_dir_off + 4..sec_dir_off + 8].copy_from_slice(&32u32.to_le_bytes());

    let signed_path = dir.path().join("SignedSetupV4.exe");
    fs::write(&signed_path, &signed_v4).unwrap();
    let parsed_v4 = read_footer_from_path(&signed_path).expect("V4 footer before Authenticode");
    assert!(
        verify_v4_footer(&signed_path, &parsed_v4, Some(&ed_pk), Some(&pq_sha)).is_ok(),
        "PE CheckSum + SecurityDir Authenticode signing must keep V4 signature valid"
    );

    // Stripped uninstaller from Authenticode-signed setup must zero CheckSum & SecurityDir cleanly
    let uninst_path = dir.path().join("uninstall.exe");
    // Write using verify_v4_footer directly on V4? write_stripped_uninstaller uses compile-time pins if release;
    // verify canonical CheckSum/SecurityDir zeroing when copied by write_stripped_uninstaller in debug mode:
    if !tauri_custom_installer_core::footer::require_pinned_v3() {
        write_stripped_uninstaller(&signed_path, &uninst_path).expect("strip V4 uninstaller");
        let u_bytes = fs::read(&uninst_path).unwrap();
        assert_eq!(&u_bytes[checksum_off..checksum_off + 4], &[0u8; 4]);
        assert_eq!(&u_bytes[sec_dir_off..sec_dir_off + 8], &[0u8; 8]);
        let u_footer = read_footer_from_path(&uninst_path).unwrap();
        assert!(verify_v4_footer(&uninst_path, &u_footer, Some(&ed_pk), Some(&pq_sha)).is_ok());
    }

    // Trailing slack byte past WIN_CERTIFICATE must fail closed
    let mut smuggled = signed_v4.clone();
    smuggled.push(0x90);
    let smuggled_path = dir.path().join("SmuggledV4.exe");
    fs::write(&smuggled_path, &smuggled).unwrap();
    let smuggled_footer = read_footer_from_path(&smuggled_path).unwrap();
    let err = verify_v4_footer(&smuggled_path, &smuggled_footer, Some(&ed_pk), Some(&pq_sha))
        .unwrap_err();
    assert!(err.starts_with("SECURITY:"), "Unexpected error: {}", err);

    // Unaligned / missing Security Directory with trailing bytes must fail closed
    let mut raw_trailing = base_v4;
    raw_trailing.extend_from_slice(b"SLACK_BYTES");
    let raw_trailing_path = dir.path().join("RawTrailingV4.exe");
    fs::write(&raw_trailing_path, &raw_trailing).unwrap();
    let rt_footer = read_footer_from_path(&raw_trailing_path).unwrap();
    assert!(verify_v4_footer(&raw_trailing_path, &rt_footer, Some(&ed_pk), Some(&pq_sha))
        .unwrap_err()
        .starts_with("SECURITY:"));
}

#[cfg(target_os = "windows")]
#[test]
fn safe_fs_blocks_ntfs_hardlinks_without_truncating_target() {
    let dir = TempDir::new("tci-hardlink");
    let install_root = dir.path().join("InstallRoot");
    let outside_dir = dir.path().join("OutsideSecret");
    fs::create_dir_all(&install_root).unwrap();
    fs::create_dir_all(&outside_dir).unwrap();

    let outside_secret = outside_dir.join("secret.txt");
    fs::write(&outside_secret, b"TOP_SECRET_INTACT").unwrap();
    let hardlink_in_root = install_root.join("linked.txt");
    fs::hard_link(&outside_secret, &hardlink_in_root).unwrap();

    // Every safe_fs primitive must reject nNumberOfLinks > 1 WITHOUT modifying/truncating outside_secret
    assert!(verify_path_contained_no_reparse(&install_root, &hardlink_in_root)
        .unwrap_err()
        .contains("hardlink"));
    assert!(safe_create_file(&install_root, &hardlink_in_root)
        .unwrap_err()
        .contains("hardlink"));
    assert!(safe_open_read(&install_root, &hardlink_in_root)
        .unwrap_err()
        .contains("hardlink"));
    assert!(safe_remove_file(&install_root, &hardlink_in_root)
        .unwrap_err()
        .contains("hardlink"));
    assert!(atomic_write_file(&hardlink_in_root, b"OVERWRITTEN")
        .unwrap_err()
        .contains("hardlink"));
    assert_eq!(fs::read(&outside_secret).unwrap(), b"TOP_SECRET_INTACT");
}

#[test]
fn url_scheme_validation_and_multi_app_ownership_lifecycle() {
    let _env_guard = DRY_RUN_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    // 1. Scheme & extension validation
    assert_eq!(normalize_and_validate_url_scheme("MyApp://").unwrap(), "myapp");
    assert_eq!(
        normalize_and_validate_url_scheme("com.acme.game+v2").unwrap(),
        "com.acme.game+v2"
    );
    for bad_scheme in [
        "",
        "http",
        "https://",
        "file",
        "javascript",
        "mailto",
        "ms-settings",
        "MS-MSDT",
        "bad scheme",
        "1invalid",
        &"a".repeat(65),
    ] {
        assert!(
            normalize_and_validate_url_scheme(bad_scheme).is_err(),
            "Expected scheme {:?} to be rejected",
            bad_scheme
        );
    }
    assert_eq!(normalize_and_validate_file_extension(".myproj").unwrap(), "myproj");
    for bad_ext in ["exe", ".bat", "ps1", "cmd", "bad..ext", ""] {
        assert!(normalize_and_validate_file_extension(bad_ext).is_err());
    }

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let prev_dry = std::env::var_os("TCI_DRY_RUN");
        std::env::set_var("TCI_DRY_RUN", "1");

        let scheme = "tci-audit-proto";
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let scheme_reg_path = format!(r"Software\tci-sandbox\Classes\{}", scheme);
        let _ = hkcu.delete_subkey_all(&scheme_reg_path);

        let dir_a = r"C:\Temp\TciAppA";
        let dir_b = r"C:\Temp\TciAppB";
        let opts_a = InstallOptions {
            app_name: "App A".to_string(),
            app_id: "com.audit.appa".to_string(),
            app_version: "1.0.0".to_string(),
            publisher: "Audit".to_string(),
            executable_name: "appa.exe".to_string(),
            install_dir: dir_a.to_string(),
            install_scope: Some("perUser".to_string()),
            create_desktop_shortcut: false,
            create_start_menu_shortcut: false,
            auto_launch_on_startup: false,
            launch_after_install: false,
            add_to_path: Some(false),
            selected_components: None,
            onboarding_data: None,
        };
        let mut man_a = AppManifest {
            app_name: "App A".to_string(),
            app_id: "com.audit.appa".to_string(),
            version: "1.0.0".to_string(),
            publisher: "Audit".to_string(),
            executable_name: "appa.exe".to_string(),
            url_schemes: vec![scheme.to_string()],
            ..Default::default()
        };
        let snap_a = register_full_installation_with_snapshot(&opts_a, Some(&man_a), 1024).unwrap();

        let opts_b = InstallOptions {
            app_name: "App B".to_string(),
            app_id: "com.audit.appb".to_string(),
            executable_name: "appb.exe".to_string(),
            install_dir: dir_b.to_string(),
            ..opts_a.clone()
        };
        let man_b = AppManifest {
            app_name: "App B".to_string(),
            app_id: "com.audit.appb".to_string(),
            executable_name: "appb.exe".to_string(),
            ..man_a.clone()
        };
        let snap_b = register_full_installation_with_snapshot(&opts_b, Some(&man_b), 1024).unwrap();
        assert!(!snap_b.url_schemes[0].created_by_tci);
        assert_eq!(
            snap_b.url_schemes[0].previous_owner_app_id.as_deref(),
            Some("com.audit.appa")
        );

        // Uninstall A: B must remain intact!
        restore_and_remove_registry_entries(
            "com.audit.appa",
            "App A",
            Some("perUser"),
            Some("appa.exe"),
            &[scheme.to_string()],
            &[],
            Some(dir_a),
            Some(&snap_a),
        )
        .unwrap();
        {
            let k = hkcu.open_subkey(&scheme_reg_path).expect("App B scheme must stay");
            let owner: String = k.get_value("TciOwnerAppId").unwrap();
            assert_eq!(owner, "com.audit.appb");
            let cmd: String = k.open_subkey(r"shell\open\command").unwrap().get_value("").unwrap();
            assert_eq!(cmd, r#""C:\Temp\TciAppB\appb.exe" "%1""#);
        }

        // Uninstall B: App A ownership and command must be cleanly restored
        restore_and_remove_registry_entries(
            "com.audit.appb",
            "App B",
            Some("perUser"),
            Some("appb.exe"),
            &[scheme.to_string()],
            &[],
            Some(dir_b),
            Some(&snap_b),
        )
        .unwrap();
        {
            let k = hkcu.open_subkey(&scheme_reg_path).expect("App A scheme must restore");
            let owner: String = k.get_value("TciOwnerAppId").unwrap();
            assert_eq!(owner, "com.audit.appa");
            let cmd: String = k.open_subkey(r"shell\open\command").unwrap().get_value("").unwrap();
            assert_eq!(cmd, r#""C:\Temp\TciAppA\appa.exe" "%1""#);
        }

        // Uninstall A again: key is removed cleanly
        restore_and_remove_registry_entries(
            "com.audit.appa",
            "App A",
            Some("perUser"),
            Some("appa.exe"),
            &[scheme.to_string()],
            &[],
            Some(dir_a),
            Some(&snap_a),
        )
        .unwrap();
        assert!(hkcu.open_subkey(&scheme_reg_path).is_err());

        man_a.url_schemes.clear();
        let _ = man_a;
        match prev_dry {
            Some(v) => std::env::set_var("TCI_DRY_RUN", v),
            None => std::env::remove_var("TCI_DRY_RUN"),
        }
    }
}

#[test]
fn uninstaller_blocks_tampered_manifest_shortcuts_certs_and_schemes() {
    let dir = TempDir::new("tci-uninst-tamper");
    let foreign_lnk = dir.path().join("foreign.lnk");
    fs::write(&foreign_lnk, b"LNK_BYTES").unwrap();

    // remove_shortcuts must never delete .lnk files outside Desktop/Start Menu
    remove_shortcuts(
        "UnrelatedApp",
        None,
        &[foreign_lnk.to_string_lossy().to_string()],
    );
    assert!(foreign_lnk.exists(), "Foreign .lnk outside shell roots must not be deleted");

    let legit_thumb = "aa".repeat(32);
    let evil_thumb = "bb".repeat(32);
    let signed_manifest = AppManifest {
        app_id: "com.acme.app".to_string(),
        url_schemes: vec!["acme".to_string()],
        file_associations: vec![FileAssociation {
            ext: "acme".to_string(),
            name: "Acme File".to_string(),
            ..Default::default()
        }],
        certificates: vec![CertificateConfig {
            path: ".tci/certs/pub.cer".to_string(),
            store: "TrustedPublisher".to_string(),
            scope: "currentUser".to_string(),
            sha256_thumbprint: Some(legit_thumb.clone()),
            remove_on_uninstall: true,
            allow_root_ca: false,
        }],
        ..Default::default()
    };

    let tampered_certs = vec![
        InstalledCertificateEntry {
            sha256_thumbprint: legit_thumb.clone(),
            store: "TrustedPublisher".to_string(),
            scope: "currentUser".to_string(),
            added_by_tci: true,
            remove_on_uninstall: true,
        },
        InstalledCertificateEntry {
            sha256_thumbprint: evil_thumb,
            store: "Root".to_string(),
            scope: "localMachine".to_string(),
            added_by_tci: true,
            remove_on_uninstall: true,
        },
    ];
    let filtered_certs = filter_uninstall_certificates(&tampered_certs, Some(&signed_manifest));
    assert_eq!(filtered_certs.len(), 1);
    assert_eq!(filtered_certs[0].sha256_thumbprint, legit_thumb);

    let filtered_schemes = filter_uninstall_url_schemes(
        &["acme".to_string(), "https".to_string(), "evil".to_string()],
        Some(&signed_manifest),
    );
    assert_eq!(filtered_schemes, vec!["acme".to_string()]);

    let filtered_assocs = filter_uninstall_file_associations(
        &["acme".to_string(), "exe".to_string()],
        Some(&signed_manifest),
    );
    assert_eq!(filtered_assocs, vec!["acme".to_string()]);

    // safe_remove_dir_tree must refuse NTFS junctions inside user data purge
    #[cfg(target_os = "windows")]
    {
        let base = dir.path().join("LocalAppData");
        let app_data = base.join("AcmeApp");
        let victim = dir.path().join("VictimData");
        fs::create_dir_all(&app_data).unwrap();
        fs::create_dir_all(&victim).unwrap();
        fs::write(victim.join("keep.txt"), b"SAFE").unwrap();
        let junction = app_data.join("linked_cache");
        create_ntfs_junction(&junction, &victim).expect("create junction");
        assert!(safe_remove_dir_tree(&base, &app_data).is_err());
        assert!(victim.join("keep.txt").exists());
    }
}

#[test]
fn archive_file_dir_case_collision_and_conin_rejected() {
    let _cancel_guard = EXTRACTION_CANCEL_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = TempDir::new("tci-file-dir-collide");

    assert!(sanitize_archive_entry_path("CONIN$").is_none());
    assert!(sanitize_archive_entry_path("sub/CONOUT$.txt").is_none());

    let mut zip_buf = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(Cursor::new(&mut zip_buf));
        let opts = zip::write::SimpleFileOptions::default();
        zw.add_directory("Assets/", opts).unwrap();
        zw.start_file("assets", opts).unwrap();
        zw.write_all(b"COLLIDING_FILE").unwrap();
        zw.finish().unwrap();
    }
    let err = extract_payload_staged(Cursor::new(zip_buf), &dir.path().join("out"), None, |_| {})
        .err()
        .expect("File/directory case collision in ZIP must fail");
    assert!(err.contains("case collision"), "Unexpected error: {}", err);
}

#[test]
fn root_ca_disabled_without_feature_flag_and_wrapper_defaults_false() {
    let dir = TempDir::new("tci-root-ca-gate");
    let cert_path = dir.path().join("ca.cer");
    let der: Vec<u8> = [0x30u8, 0x22u8, 0x02u8].repeat(12);
    fs::write(&cert_path, &der).unwrap();
    let hex: String = Sha256::digest(&der)
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect();

    // Legacy wrapper must always refuse Root store
    let wrapper_err =
        install_certificate_file(dir.path(), "ca.cer", "Root", "currentUser", Some(&hex))
            .unwrap_err();
    assert!(wrapper_err.starts_with("SECURITY:"));

    // Without `root-ca-install` feature, even allow_root_ca=true must fail closed
    #[cfg(not(feature = "root-ca-install"))]
    {
        let gate_err = install_certificate_file_with_policy(
            dir.path(),
            "ca.cer",
            "Root",
            "currentUser",
            Some(&hex),
            false,
            true,
        )
        .unwrap_err();
        assert!(gate_err.contains("root-ca-install"));
    }
}
