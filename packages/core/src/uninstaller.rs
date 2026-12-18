use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use crate::certs::{normalize_allowed_scope, normalize_allowed_store, normalize_sha256_thumbprint};
use crate::disk::is_dangerous_install_path;
use crate::extractor::{read_install_manifest, sanitize_archive_entry_path};
use crate::models::{
    AppManifest, HookAction, InstallManifest, InstalledCertificateEntry, UninstallOptions,
    UninstallProgress,
};
use crate::process::close_running_app_processes_strict;
use crate::registry::{check_existing_installation_with_name, restore_and_remove_registry_entries};
use crate::safe_fs::{
    create_restricted_directory, lock_verified_executable, safe_remove_dir_self,
    safe_remove_dir_tree, safe_remove_empty_dir, safe_remove_file, schedule_delete_on_reboot,
    verify_path_contained_no_reparse,
};
use crate::shortcuts::remove_shortcuts;

pub use crate::safe_fs::is_reparse_point;

fn collect_signed_cert_allowlist(auth: &AppManifest) -> Vec<(String, String, String)> {
    let mut allowed = Vec::new();
    let mut push_cert = |thumb: Option<&str>, store: &str, scope: &str| {
        if let (Some(t), Ok(st), Ok(sc)) = (
            thumb.and_then(|s| normalize_sha256_thumbprint(s).ok()),
            normalize_allowed_store(store),
            normalize_allowed_scope(scope),
        ) {
            allowed.push((t, st.to_string(), sc.to_string()));
        }
    };
    for cert in &auth.certificates {
        push_cert(cert.sha256_thumbprint.as_deref(), &cert.store, &cert.scope);
    }
    if let Some(ref hooks) = auth.hooks {
        for hook in hooks.pre_install.iter().chain(hooks.post_install.iter()) {
            if let HookAction::InstallCertificate {
                store,
                scope,
                sha256_thumbprint,
                ..
            } = hook
            {
                push_cert(sha256_thumbprint.as_deref(), store, scope);
            }
        }
    }
    allowed
}

/// Filters certificate removal candidates from user-writable `.tci/manifest.json` against the
/// signed `AppManifest` embedded in `uninstall.exe` so a tampered manifest cannot delete arbitrary system certificates.
pub fn filter_uninstall_certificates(
    installed: &[InstalledCertificateEntry],
    authoritative: Option<&AppManifest>,
) -> Vec<InstalledCertificateEntry> {
    let Some(auth) = authoritative else {
        return installed
            .iter()
            .filter(|c| {
                c.added_by_tci
                    && c.remove_on_uninstall
                    && !c.store.trim().eq_ignore_ascii_case("Root")
            })
            .cloned()
            .collect();
    };

    let allowed = collect_signed_cert_allowlist(auth);
    installed
        .iter()
        .filter(|c| {
            if !c.added_by_tci || !c.remove_on_uninstall {
                return false;
            }
            let Ok(norm_t) = normalize_sha256_thumbprint(&c.sha256_thumbprint) else {
                return false;
            };
            let Ok(norm_st) = normalize_allowed_store(&c.store) else {
                return false;
            };
            let Ok(norm_sc) = normalize_allowed_scope(&c.scope) else {
                return false;
            };
            allowed
                .iter()
                .any(|(at, ast, asc)| at == &norm_t && ast == norm_st && asc == norm_sc)
        })
        .cloned()
        .collect()
}

/// Bounds URL schemes read from `.tci/manifest.json` to those declared in the signed `AppManifest`.
pub fn filter_uninstall_url_schemes(
    recorded: &[String],
    authoritative: Option<&AppManifest>,
) -> Vec<String> {
    let norm = |s: &str| {
        s.trim()
            .trim_end_matches("://")
            .trim_end_matches(':')
            .to_ascii_lowercase()
    };
    let Some(auth) = authoritative else {
        return recorded.to_vec();
    };
    let allowed: std::collections::HashSet<String> = auth
        .url_schemes
        .iter()
        .map(|s| norm(s))
        .filter(|s| !s.is_empty())
        .collect();
    recorded
        .iter()
        .filter(|s| allowed.contains(&norm(s)))
        .cloned()
        .collect()
}

/// Bounds file associations read from `.tci/manifest.json` to those declared in the signed `AppManifest`.
pub fn filter_uninstall_file_associations(
    recorded: &[String],
    authoritative: Option<&AppManifest>,
) -> Vec<String> {
    let norm = |e: &str| e.trim().trim_start_matches('.').to_ascii_lowercase();
    let Some(auth) = authoritative else {
        return recorded.to_vec();
    };
    let allowed: std::collections::HashSet<String> = auth
        .file_associations
        .iter()
        .map(|a| norm(&a.ext))
        .filter(|e| !e.is_empty())
        .collect();
    recorded
        .iter()
        .filter(|e| allowed.contains(&norm(e)))
        .cloned()
        .collect()
}

fn resolve_bounded_install_scope<'a>(
    manifest_scope: &'a str,
    authoritative: Option<&'a AppManifest>,
) -> &'a str {
    if let Some(auth) = authoritative {
        if auth.install_mode.eq_ignore_ascii_case("perMachine") {
            return "perMachine";
        }
        if auth.install_mode.eq_ignore_ascii_case("perUser") {
            return "perUser";
        }
        if manifest_scope.eq_ignore_ascii_case("perMachine") {
            return "perMachine";
        }
        return "perUser";
    }
    if manifest_scope.eq_ignore_ascii_case("perMachine") {
        "perMachine"
    } else {
        "perUser"
    }
}

/// Verifies that `dir` is a legitimate installation directory belonging to `expected_app_id`:
/// - Must pass `is_dangerous_install_path` and not be a reparse point
/// - Must contain `<dir>\.tci\manifest.json` without any reparse-point ancestors
/// - Manifest `app_id` must match `expected_app_id` (and `executable_name` if provided)
pub fn verify_dir_ownership(
    dir: &Path,
    expected_app_id: &str,
    expected_exe: &str,
) -> Result<InstallManifest, String> {
    if let Some(err) = is_dangerous_install_path(dir) {
        return Err(format!("INVALID_PATH: {}", err));
    }
    if is_reparse_point(dir) {
        return Err("SECURITY: Refusing to uninstall from a symlink/reparse directory.".to_string());
    }
    if !dir.exists() || !dir.is_dir() {
        return Err(format!(
            "UNVERIFIED_TARGET: Installation directory {:?} does not exist.",
            dir
        ));
    }

    let clean_app_id = expected_app_id.trim();
    if clean_app_id.is_empty() {
        return Err("UNVERIFIED_TARGET: Missing application identifier for ownership check.".to_string());
    }

    let manifest_path = dir.join(".tci").join("manifest.json");
    verify_path_contained_no_reparse(dir, &manifest_path)?;
    let bytes = fs::read(&manifest_path).map_err(|_| {
        format!(
            "UNVERIFIED_TARGET: Missing .tci/manifest.json in {:?}; refusing unverified uninstallation.",
            dir
        )
    })?;
    let manifest: InstallManifest = serde_json::from_slice(&bytes).map_err(|e| {
        format!(
            "UNVERIFIED_TARGET: Corrupt .tci/manifest.json in {:?}: {}",
            dir, e
        )
    })?;

    if manifest.app_id != clean_app_id {
        return Err(format!(
            "UNVERIFIED_TARGET: Installation manifest app_id '{}' does not match expected '{}'.",
            manifest.app_id, clean_app_id
        ));
    }

    let clean_exe = expected_exe.trim();
    if !clean_exe.is_empty() && !manifest.executable_name.eq_ignore_ascii_case(clean_exe) {
        return Err(format!(
            "UNVERIFIED_TARGET: Installation manifest executable '{}' does not match expected '{}'.",
            manifest.executable_name, clean_exe
        ));
    }

    if !manifest.executable_name.is_empty() {
        let exe_path = dir.join(&manifest.executable_name);
        if exe_path.exists() {
            verify_path_contained_no_reparse(dir, &exe_path)?;
        }
    }

    Ok(manifest)
}

/// Resolves the authoritative installation directory for uninstallation.
/// Every candidate source (1. exe parent, 2. Registry `InstallLocation`, 3. `options.install_dir`)
/// MUST pass strict `.tci\manifest.json` + `app_id` + executable ownership verification (`verify_dir_ownership`).
/// Fails closed if no verified installation directory can be proven.
pub fn resolve_authoritative_uninstall_dir(
    options: &UninstallOptions,
    app_name: &str,
    executable_name: &str,
) -> Result<PathBuf, String> {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            if parent.join(".tci").join("manifest.json").exists()
                && verify_dir_ownership(parent, &options.app_id, executable_name).is_ok()
            {
                return Ok(parent.to_path_buf());
            }
        }
    }

    if let Some(existing) = check_existing_installation_with_name(&options.app_id, Some(app_name)) {
        if !existing.install_path.trim().is_empty() {
            let p = PathBuf::from(existing.install_path.trim());
            if verify_dir_ownership(&p, &options.app_id, executable_name).is_ok() {
                return Ok(p);
            }
        }
    }

    let candidate = PathBuf::from(options.install_dir.trim());
    verify_dir_ownership(&candidate, &options.app_id, executable_name)?;
    Ok(candidate)
}

pub fn execute_uninstallation<F>(
    options: &UninstallOptions,
    app_name: &str,
    executable_name: &str,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(UninstallProgress),
{
    let install_dir = resolve_authoritative_uninstall_dir(options, app_name, executable_name)?;
    let manifest = verify_dir_ownership(&install_dir, &options.app_id, executable_name)?;

    let signed_manifest = std::env::current_exe()
        .ok()
        .and_then(|p| crate::footer::read_appended_manifest(&p));

    let effective_app_id = signed_manifest
        .as_ref()
        .map(|m| m.app_id.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(manifest.app_id.as_str());
    let effective_app_name = signed_manifest
        .as_ref()
        .map(|m| m.app_name.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if manifest.app_name.trim().is_empty() {
                app_name
            } else {
                manifest.app_name.as_str()
            }
        });
    let effective_exe = signed_manifest
        .as_ref()
        .map(|m| m.executable_name.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if manifest.executable_name.trim().is_empty() {
                executable_name
            } else {
                manifest.executable_name.as_str()
            }
        });
    let effective_scope =
        resolve_bounded_install_scope(&manifest.install_scope, signed_manifest.as_ref());
    let start_menu_folder = signed_manifest
        .as_ref()
        .and_then(|m| m.start_menu_folder.as_deref());
    let allowed_certs =
        filter_uninstall_certificates(&manifest.installed_certificates, signed_manifest.as_ref());
    let allowed_schemes =
        filter_uninstall_url_schemes(&manifest.url_schemes_registered, signed_manifest.as_ref());
    let allowed_assocs = filter_uninstall_file_associations(
        &manifest.file_associations_registered,
        signed_manifest.as_ref(),
    );

    // 1. Check & terminate running processes strictly inside `install_dir`
    on_progress(UninstallProgress {
        stage: "closing_process".into(),
        percent: 15.0,
        message: format!("Closing running instances of {}...", effective_app_name),
    });

    let _ = close_running_app_processes_strict(effective_exe, &install_dir);

    // 2. Delete installed files based on `.tci/manifest.json` using handle-verified `safe_fs`
    on_progress(UninstallProgress {
        stage: "deleting_files".into(),
        percent: 45.0,
        message: "Removing installed application files...".into(),
    });

    if install_dir.exists() {
        remove_installed_files_from_dir(&install_dir, Some(&manifest), effective_exe);
    }

    // 3. Purge user data (%APPDATA%\<app_id>, %LOCALAPPDATA%\<app_id>) if requested
    if options.purge_user_data {
        on_progress(UninstallProgress {
            stage: "purging_data".into(),
            percent: 65.0,
            message: "Removing application settings and WebView2 cache...".into(),
        });
        purge_application_user_data(effective_app_id, effective_app_name);
    }

    // Remove backup manifest in %LOCALAPPDATA%\tci\<app_id>
    if let Some(local_data) = dirs::data_local_dir() {
        let tci_backup = local_data.join("tci").join(effective_app_id);
        if tci_backup.exists() && !is_reparse_point(&tci_backup) {
            let _ = safe_remove_file(&tci_backup, &tci_backup.join("manifest.json"));
            let _ = safe_remove_empty_dir(local_data.as_path(), &tci_backup);
        }
    }

    // 4. Clean up certificates that TCI installed and marked `remove_on_uninstall` (bounded by signed manifest)
    for cert in &allowed_certs {
        if cert.added_by_tci && cert.remove_on_uninstall {
            let _ = crate::certs::remove_certificate_by_thumbprint(
                &cert.sha256_thumbprint,
                &cert.store,
                &cert.scope,
            );
        }
    }

    // 5. Remove shortcuts (strictly contained inside Desktop / Start Menu roots)
    on_progress(UninstallProgress {
        stage: "removing_shortcuts".into(),
        percent: 80.0,
        message: "Removing Desktop and Start Menu shortcuts...".into(),
    });
    remove_shortcuts(
        effective_app_name,
        start_menu_folder,
        &manifest.shortcuts_created,
    );

    // 6. Restore / remove registry entries strictly scoped and bounded by signed manifest
    on_progress(UninstallProgress {
        stage: "removing_registry".into(),
        percent: 92.0,
        message: "Removing Windows Registry entries...".into(),
    });
    restore_and_remove_registry_entries(
        effective_app_id,
        effective_app_name,
        Some(effective_scope),
        Some(effective_exe),
        &allowed_schemes,
        &allowed_assocs,
        Some(&install_dir.to_string_lossy()),
        manifest.registry_snapshot.as_ref(),
    )?;

    // 7. Spawn background worker to remove `uninstall.exe` and any now-empty directories
    if install_dir.exists() {
        let _ = spawn_cleanup_worker(&install_dir, effective_app_id, effective_app_name);
    }

    on_progress(UninstallProgress {
        stage: "finished".into(),
        percent: 100.0,
        message: format!("{} was cleanly uninstalled.", effective_app_name),
    });

    Ok(())
}

/// Removes ONLY the files and directories recorded in `InstallManifest`,
/// verifying every parent component and file handle via `safe_fs` to prevent junction/TOCTOU escapes.
/// Fails closed (deletes nothing) if `manifest` is `None`.
pub fn remove_installed_files_from_dir(
    install_dir: &Path,
    manifest: Option<&InstallManifest>,
    _executable_name: &str,
) {
    if is_dangerous_install_path(install_dir).is_some() || is_reparse_point(install_dir) {
        return;
    }

    let Some(m) = manifest else {
        return;
    };

    for entry in &m.files {
        if let Some(rel) = sanitize_archive_entry_path(&entry.relative_path) {
            let file_path = install_dir.join(rel);
            let _ = safe_remove_file(install_dir, &file_path);
        }
    }

    // Remove .tci metadata files individually via safe_fs (never blind remove_dir_all!)
    let tci_dir = install_dir.join(".tci");
    if tci_dir.exists() && verify_path_contained_no_reparse(install_dir, &tci_dir).is_ok() {
        for known in ["manifest.json", "onboarding.json"] {
            let _ = safe_remove_file(install_dir, &tci_dir.join(known));
        }
        let certs_dir = tci_dir.join("certs");
        if certs_dir.exists() && verify_path_contained_no_reparse(install_dir, &certs_dir).is_ok() {
            if let Ok(entries) = fs::read_dir(&certs_dir) {
                for item in entries.flatten() {
                    let _ = safe_remove_file(install_dir, &item.path());
                }
            }
            let _ = safe_remove_empty_dir(install_dir, &certs_dir);
        }
        let _ = safe_remove_empty_dir(install_dir, &tci_dir);
    }

    // Remove recorded subdirectories in reverse order (deepest first), only if empty
    let mut sorted_dirs = m.directories.clone();
    sorted_dirs.sort_by_key(|b| std::cmp::Reverse(b.len()));
    for d in sorted_dirs {
        if let Some(rel) = sanitize_archive_entry_path(&d) {
            let dir_path = install_dir.join(rel);
            let _ = safe_remove_empty_dir(install_dir, &dir_path);
        }
    }
}

pub fn purge_application_user_data(app_id: &str, app_name: &str) {
    let candidates: Vec<String> = [app_id.trim(), app_name.trim()]
        .into_iter()
        .filter(|s| {
            !s.is_empty()
                && !s.contains("..")
                && !s.contains('/')
                && !s.contains('\\')
                && !s.contains(':')
        })
        .map(|s| s.to_string())
        .collect();

    for base_dir in [dirs::data_dir(), dirs::data_local_dir()].into_iter().flatten() {
        for sub in &candidates {
            let target = base_dir.join(sub);
            if target.exists()
                && target.starts_with(&base_dir)
                && target != base_dir
                && verify_path_contained_no_reparse(&base_dir, &target).is_ok()
            {
                let _ = safe_remove_dir_tree(&base_dir, &target);
            }
        }
    }
}

fn spawn_cleanup_worker(install_dir: &Path, app_id: &str, app_name: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let current_exe = std::env::current_exe()
            .map_err(|e| format!("Failed locating current uninstaller executable: {}", e))?;
        let elevated = crate::commands::is_process_elevated();

        let base_dir = if elevated {
            let program_data = std::env::var_os("ProgramData")
                .map(PathBuf::from)
                .or_else(|| std::env::var_os("SystemRoot").map(|r| PathBuf::from(r).join("Temp")))
                .unwrap_or_else(std::env::temp_dir);
            let container = program_data.join("tci-cleanup");
            if !container.exists() {
                create_restricted_directory(&container, true)?;
            } else if is_reparse_point(&container) {
                return Err(format!(
                    "SECURITY: Cleanup container {:?} is a reparse point.",
                    container
                ));
            }
            container
        } else {
            let local_base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir);
            let container = local_base.join("tci-cleanup");
            if !container.exists() {
                create_restricted_directory(&container, false)?;
            } else if is_reparse_point(&container) {
                return Err(format!(
                    "SECURITY: Cleanup container {:?} is a reparse point.",
                    container
                ));
            }
            container
        };

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let worker_dir = base_dir.join(format!("w-{}-{}", std::process::id(), nonce));
        create_restricted_directory(&worker_dir, elevated)?;

        let worker_exe = worker_dir.join("tci-worker.exe");
        if let Err(err) = crate::footer::write_stripped_uninstaller(&current_exe, &worker_exe) {
            let _ = safe_remove_dir_tree(&worker_dir, &worker_dir);
            return Err(err);
        }

        let exe_lock = match lock_verified_executable(&worker_dir, &worker_exe) {
            Ok(lock) => lock,
            Err(err) => {
                let _ = safe_remove_file(&worker_dir, &worker_exe);
                let _ = safe_remove_dir_self(&worker_dir);
                return Err(err);
            }
        };

        let mut cmd = Command::new(exe_lock.path());
        cmd.args([
            "--worker-cleanup",
            install_dir.to_str().unwrap_or_default(),
            app_id,
            app_name,
        ]);

        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);

        let spawn_res = cmd.spawn();
        drop(exe_lock);
        if let Err(e) = spawn_res {
            let _ = safe_remove_file(&worker_dir, &worker_exe);
            let _ = safe_remove_dir_self(&worker_dir);
            return Err(format!("Failed to spawn cleanup worker: {}", e));
        }

        // Schedule reboot cleanup of the worker directory in case the child exits abnormally
        schedule_delete_on_reboot(&worker_exe);
        schedule_delete_on_reboot(&worker_dir);
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app_id;
        let _ = app_name;
        let uninst = install_dir.join("uninstall.exe");
        let _ = safe_remove_file(install_dir, &uninst);
        let _ = safe_remove_dir_self(install_dir);
        Ok(())
    }
}

fn normalize_dir_key(path: &str) -> String {
    path.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

pub fn run_worker_cleanup(target_dir: &str, app_id: &str, app_name: &str) {
    std::thread::sleep(std::time::Duration::from_millis(800));

    let signed_manifest = std::env::current_exe()
        .ok()
        .and_then(|p| crate::footer::read_appended_manifest(&p));
    let effective_app_id = signed_manifest
        .as_ref()
        .map(|m| m.app_id.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(app_id);
    let effective_app_name = signed_manifest
        .as_ref()
        .map(|m| m.app_name.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(app_name);

    let path = Path::new(target_dir);
    if !path.exists() || is_dangerous_install_path(path).is_some() || is_reparse_point(path) {
        return;
    }

    let uninst = path.join("uninstall.exe");
    let tci_dir = path.join(".tci");
    let local_manifest_path = tci_dir.join("manifest.json");
    let manifest_opt = read_install_manifest(path, effective_app_id);

    if local_manifest_path.exists() {
        if let Some(ref m) = manifest_opt {
            let same_id = !effective_app_id.trim().is_empty() && m.app_id == effective_app_id;
            let same_name = !effective_app_name.trim().is_empty()
                && m.app_name.eq_ignore_ascii_case(effective_app_name);
            if !same_id && !same_name {
                return;
            }
        }
    }

    let has_tci_artifacts = (uninst.exists() && !is_reparse_point(&uninst))
        || (tci_dir.exists() && !is_reparse_point(&tci_dir));
    let registry_matches =
        check_existing_installation_with_name(effective_app_id, Some(effective_app_name))
            .map(|e| normalize_dir_key(&e.install_path) == normalize_dir_key(target_dir))
            .unwrap_or(false);
    let backup_manifest_matches = manifest_opt
        .as_ref()
        .map(|m| {
            (m.app_id == effective_app_id || m.app_name.eq_ignore_ascii_case(effective_app_name))
                && normalize_dir_key(&m.install_dir) == normalize_dir_key(target_dir)
        })
        .unwrap_or(false);

    if !has_tci_artifacts && !registry_matches && !backup_manifest_matches {
        return;
    }

    for _ in 0..8 {
        if uninst.exists() {
            let _ = safe_remove_file(path, &uninst);
        }
        if tci_dir.exists() && verify_path_contained_no_reparse(path, &tci_dir).is_ok() {
            let _ = safe_remove_file(path, &tci_dir.join("manifest.json"));
            let _ = safe_remove_file(path, &tci_dir.join("onboarding.json"));
            let _ = safe_remove_empty_dir(path, &tci_dir);
        }
        // Only remove `path` if it is now completely empty
        if safe_remove_dir_self(path).unwrap_or(false) || !uninst.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(350));
    }
    let _ = safe_remove_dir_self(path);

    let scope = manifest_opt
        .as_ref()
        .map(|m| resolve_bounded_install_scope(&m.install_scope, signed_manifest.as_ref()));
    let snap = manifest_opt.as_ref().and_then(|m| m.registry_snapshot.as_ref());
    let exe_name = signed_manifest
        .as_ref()
        .map(|m| m.executable_name.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| manifest_opt.as_ref().map(|m| m.executable_name.as_str()));
    let schemes = manifest_opt
        .as_ref()
        .map(|m| filter_uninstall_url_schemes(&m.url_schemes_registered, signed_manifest.as_ref()))
        .unwrap_or_default();
    let assocs = manifest_opt
        .as_ref()
        .map(|m| {
            filter_uninstall_file_associations(
                &m.file_associations_registered,
                signed_manifest.as_ref(),
            )
        })
        .unwrap_or_default();
    let start_menu_folder = signed_manifest
        .as_ref()
        .and_then(|m| m.start_menu_folder.as_deref());

    remove_shortcuts(effective_app_name, start_menu_folder, &[]);
    let _ = restore_and_remove_registry_entries(
        effective_app_id,
        effective_app_name,
        scope,
        exe_name,
        &schemes,
        &assocs,
        Some(target_dir),
        snap,
    );
}
