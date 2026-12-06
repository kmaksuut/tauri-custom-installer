use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use tauri_custom_installer_core::certs::{
    install_certificate_file_with_policy, verify_cert_thumbprint,
};
use tauri_custom_installer_core::commands::{run_declarative_hooks, validate_external_url};
use tauri_custom_installer_core::extractor::{
    extract_payload_staged, sanitize_archive_entry_path, write_install_manifest,
};
use tauri_custom_installer_core::footer::{
    build_v3_signing_message, enforce_footer_policy, read_appended_manifest_checked,
    read_appended_ui_zip, read_footer_from_path, transform_armor_v3_bytes,
    validate_footer_bounds, verify_v3_footer, write_stripped_uninstaller, TciFooter,
    ARMOR_SECTION_MANIFEST, ARMOR_SECTION_UI, SFX_V3_DOMAIN_SETUP, SFX_V3_DOMAIN_UNINSTALLER,
    TCI_FOOTER_SIZE_V3,
};
use tauri_custom_installer_core::models::{
    HookAction, HookErrorPolicy, InstallManifest, UninstallOptions,
};
use tauri_custom_installer_core::process::check_running_process_in_dir;
use tauri_custom_installer_core::safe_fs::{
    create_restricted_directory, lock_verified_executable, safe_create_dir_all, safe_create_file,
    safe_open_read, safe_remove_file, verify_path_contained_no_reparse,
};
use tauri_custom_installer_core::uninstaller::resolve_authoritative_uninstall_dir;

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
fn footer_policy_rejects_v1_v2_when_pinned_v3_required() {
    let v2 = TciFooter {
        format_version: 2,
        is_v2_armored: true,
        ..Default::default()
    };
    let v3 = TciFooter {
        format_version: 3,
        ..Default::default()
    };
    assert!(enforce_footer_policy(&v2, true).is_err());
    assert!(enforce_footer_policy(&v2, false).is_ok());
    assert!(enforce_footer_policy(&v3, true).is_ok());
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
