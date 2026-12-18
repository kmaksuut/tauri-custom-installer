use crate::models::{
    AppManifest, FileAssociation, FileAssociationSnapshot, InstallOptions, RegistrySnapshot,
    UrlSchemeSnapshot,
};

#[cfg(target_os = "windows")]
use winreg::enums::*;
#[cfg(target_os = "windows")]
use winreg::RegKey;

#[derive(Debug, Clone)]
pub struct ExistingInstall {
    pub version: String,
    pub install_path: String,
    pub scope: String,
    pub desktop_shortcut: Option<bool>,
    pub start_menu_shortcut: Option<bool>,
    pub autostart: Option<bool>,
    pub legacy_nsis_uninstall: Option<String>,
}

pub(crate) fn is_dry_run() -> bool {
    #[cfg(debug_assertions)]
    {
        std::env::var("TCI_DRY_RUN")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

fn uninstall_subkey_path(key_name: &str) -> String {
    if is_dry_run() {
        format!(
            r"Software\tci-sandbox\Microsoft\Windows\CurrentVersion\Uninstall\{}",
            key_name
        )
    } else {
        format!(
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{}",
            key_name
        )
    }
}

/// Compares two semantic version strings (e.g. `"1.2.0"` vs `"1.1.9"`).
/// Returns `Ordering::Greater` if `a > b`, `Ordering::Equal` if `a == b`, `Ordering::Less` if `a < b`.
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parse_parts = |s: &str| -> Vec<u64> {
        s.trim_start_matches('v')
            .split(|c: char| !c.is_ascii_digit())
            .filter(|p| !p.is_empty())
            .filter_map(|p| p.parse::<u64>().ok())
            .collect()
    };
    let va = parse_parts(a);
    let vb = parse_parts(b);
    let max_len = va.len().max(vb.len());
    for i in 0..max_len {
        let pa = *va.get(i).unwrap_or(&0);
        let pb = *vb.get(i).unwrap_or(&0);
        match pa.cmp(&pb) {
            std::cmp::Ordering::Equal => continue,
            non_eq => return non_eq,
        }
    }
    std::cmp::Ordering::Equal
}

/// Determines the installation action (`"install"`, `"upgrade"`, `"repair"`, or `"downgrade"`)
/// based on the existing installed version and the target manifest version.
pub fn determine_install_action(existing_version: Option<&str>, target_version: &str) -> String {
    match existing_version {
        None => "install".to_string(),
        Some(ex) if ex.trim().is_empty() => "install".to_string(),
        Some(ex) => match compare_versions(target_version, ex) {
            std::cmp::Ordering::Greater => "upgrade".to_string(),
            std::cmp::Ordering::Equal => "repair".to_string(),
            std::cmp::Ordering::Less => "downgrade".to_string(),
        },
    }
}

const RESERVED_URL_SCHEMES: &[&str] = &[
    "http",
    "https",
    "mailto",
    "file",
    "ftp",
    "ftps",
    "javascript",
    "vbscript",
    "data",
    "blob",
    "about",
    "tel",
    "sms",
    "ws",
    "wss",
    "shell",
    "search-ms",
    "search",
    "res",
    "mhtml",
    "its",
    "mk",
    "view-source",
    "chrome",
    "edge",
    "brave",
    "opera",
    "firefox",
    "tauri",
    "tci",
    "ipc",
    "asset",
    "smb",
    "ldap",
    "ldaps",
    "nfs",
    "ssh",
    "telnet",
    "rdp",
    "vnc",
    "callto",
    "news",
    "nntp",
    "gopher",
    "wais",
    "cid",
    "mid",
    "urn",
    "hcp",
    "help",
];

const BLOCKED_FILE_EXTENSIONS: &[&str] = &[
    "exe", "bat", "cmd", "com", "scr", "msi", "msp", "ps1", "vbs", "vbe", "js", "jse", "wsf",
    "wsh", "hta", "lnk", "pif", "cpl", "dll", "sys", "reg", "inf",
];

/// Validates a custom deep-link URL scheme against RFC 3986 syntax (`^[A-Za-z][A-Za-z0-9+.-]{0,63}$`)
/// and blocks reserved Windows / browser / protocol-hijack schemes (including `ms-*`).
pub fn normalize_and_validate_url_scheme(raw: &str) -> Result<String, String> {
    let clean = raw
        .trim()
        .trim_end_matches("://")
        .trim_end_matches(':')
        .to_ascii_lowercase();
    if clean.is_empty() || clean.len() > 64 {
        return Err(format!(
            "SECURITY: URL scheme '{}' is empty or exceeds 64 characters.",
            raw
        ));
    }
    let mut chars = clean.chars();
    let Some(first) = chars.next() else {
        return Err("SECURITY: Empty URL scheme.".to_string());
    };
    if !first.is_ascii_alphabetic()
        || !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return Err(format!(
            "SECURITY: Invalid RFC 3986 URL scheme syntax '{}'.",
            raw
        ));
    }
    if clean.starts_with("ms-") || RESERVED_URL_SCHEMES.contains(&clean.as_str()) {
        return Err(format!(
            "SECURITY: Reserved or privileged URL scheme '{}' cannot be registered.",
            clean
        ));
    }
    Ok(clean)
}

/// Validates a file association extension (`^[A-Za-z0-9_-]{1,32}$`) and blocks executable/script types.
pub fn normalize_and_validate_file_extension(raw: &str) -> Result<String, String> {
    let clean = raw.trim().trim_start_matches('.').to_ascii_lowercase();
    if clean.is_empty() || clean.len() > 32 {
        return Err(format!(
            "SECURITY: File extension '{}' is empty or exceeds 32 characters.",
            raw
        ));
    }
    if !clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Err(format!(
            "SECURITY: Invalid file extension '{}'.",
            raw
        ));
    }
    if BLOCKED_FILE_EXTENSIONS.contains(&clean.as_str()) {
        return Err(format!(
            "SECURITY: Executable/script extension '.{}' cannot be hijacked via file association.",
            clean
        ));
    }
    Ok(clean)
}

#[cfg(target_os = "windows")]
fn validate_registry_exe_path(exe_path: &str) -> Result<(), String> {
    if exe_path.trim().is_empty()
        || exe_path.contains('"')
        || exe_path.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Err("SECURITY: Invalid executable path for registry command registration.".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn is_safe_restored_reg_value(val: &str) -> bool {
    val.len() <= 1024 && !val.bytes().any(|b| b < 0x20 || b == 0x7f)
}

#[cfg(target_os = "windows")]
fn extract_command_executable(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        Some(rest[..end].trim().replace('/', "\\").to_ascii_lowercase())
    } else {
        trimmed
            .split_whitespace()
            .next()
            .map(|s| s.replace('/', "\\").to_ascii_lowercase())
    }
}

#[cfg(target_os = "windows")]
fn command_targets_our_executable(
    cmd: &str,
    executable_name: Option<&str>,
    install_dir: Option<&str>,
) -> bool {
    let Some(cmd_exe) = extract_command_executable(cmd) else {
        return false;
    };
    let Some(exe_name) = executable_name.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return false;
    };
    let exe_lower = exe_name.to_ascii_lowercase();
    if let Some(dir) = install_dir.map(|d| d.trim()).filter(|d| !d.is_empty()) {
        let expected = format!(
            "{}\\{}",
            dir.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase(),
            exe_lower
        );
        cmd_exe == expected
    } else {
        std::path::Path::new(&cmd_exe)
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase() == exe_lower)
            .unwrap_or(false)
    }
}

pub fn check_existing_installation(app_id: &str) -> Option<ExistingInstall> {
    check_existing_installation_with_name(app_id, None)
}

/// Checks HKCU and HKLM for an existing installation by `app_id` or `app_name`
/// (which also detects existing Tauri NSIS installations for seamless migration).
pub fn check_existing_installation_with_name(
    app_id: &str,
    app_name: Option<&str>,
) -> Option<ExistingInstall> {
    #[cfg(target_os = "windows")]
    {
        let mut candidates = vec![app_id.to_string()];
        if let Some(name) = app_name {
            if !name.is_empty() && name != app_id {
                candidates.push(name.to_string());
            }
        }

        let hives = [
            (RegKey::predef(HKEY_CURRENT_USER), "perUser"),
            (RegKey::predef(HKEY_LOCAL_MACHINE), "perMachine"),
        ];

        for (hive, scope) in hives {
            for candidate in &candidates {
                let path = uninstall_subkey_path(candidate);
                if let Ok(key) = hive.open_subkey(&path) {
                    let version: String = key.get_value("DisplayVersion").unwrap_or_default();
                    let install_path: String = key
                        .get_value("InstallLocation")
                        .unwrap_or_default();
                    if install_path.is_empty() && version.is_empty() {
                        continue;
                    }
                    let desktop_shortcut: Option<u32> = key.get_value("TciDesktopShortcut").ok();
                    let start_menu_shortcut: Option<u32> =
                        key.get_value("TciStartMenuShortcut").ok();
                    let autostart: Option<u32> = key.get_value("TciAutostart").ok();
                    let uninstall_str: Option<String> = key
                        .get_value("QuietUninstallString")
                        .ok()
                        .or_else(|| key.get_value("UninstallString").ok());

                    let is_legacy_nsis = candidate != app_id
                        && key.get_value::<String, _>("TciInstallScope").is_err();

                    return Some(ExistingInstall {
                        version,
                        install_path,
                        scope: scope.to_string(),
                        desktop_shortcut: desktop_shortcut.map(|v| v != 0),
                        start_menu_shortcut: start_menu_shortcut.map(|v| v != 0),
                        autostart: autostart.map(|v| v != 0),
                        legacy_nsis_uninstall: if is_legacy_nsis { uninstall_str } else { None },
                    });
                }
            }
        }
    }
    let _ = app_id;
    let _ = app_name;
    None
}

pub fn register_uninstall_entry(
    options: &InstallOptions,
    total_size_bytes: u64,
) -> Result<(), String> {
    register_full_installation(options, None, total_size_bytes)
}

pub fn register_full_installation(
    options: &InstallOptions,
    manifest: Option<&AppManifest>,
    total_size_bytes: u64,
) -> Result<(), String> {
    register_full_installation_with_snapshot(options, manifest, total_size_bytes).map(|_| ())
}

pub fn register_full_installation_with_snapshot(
    options: &InstallOptions,
    manifest: Option<&AppManifest>,
    total_size_bytes: u64,
) -> Result<RegistrySnapshot, String> {
    let scope = options
        .install_scope
        .as_deref()
        .unwrap_or("perUser")
        .to_string();

    let mut snapshot = RegistrySnapshot {
        install_scope: scope.clone(),
        file_associations: Vec::new(),
        url_schemes: Vec::new(),
        previous_run_value: None,
        added_to_path: false,
    };

    #[cfg(target_os = "windows")]
    {
        let use_hklm = scope.eq_ignore_ascii_case("perMachine") && !is_dry_run();
        let root = if use_hklm {
            RegKey::predef(HKEY_LOCAL_MACHINE)
        } else {
            RegKey::predef(HKEY_CURRENT_USER)
        };

        let uninstall_path = uninstall_subkey_path(&options.app_id);
        let (key, _) = root
            .create_subkey(&uninstall_path)
            .map_err(|e| format!("Failed to create registry subkey '{}': {}", uninstall_path, e))?;

        let exe_path = format!(
            r"{}\{}",
            options.install_dir.trim_end_matches('\\'),
            options.executable_name
        );
        let uninstall_exe_path = format!(
            r"{}\uninstall.exe",
            options.install_dir.trim_end_matches('\\')
        );
        let icon_path = format!(r"{},0", exe_path);
        let estimated_size_kb: u32 = (total_size_bytes / 1024).min(u32::MAX as u64) as u32;

        // Parse major.minor version numbers
        let mut ver_parts = options
            .app_version
            .trim_start_matches('v')
            .split('.')
            .filter_map(|p| p.parse::<u32>().ok());
        let ver_major: u32 = ver_parts.next().unwrap_or(1);
        let ver_minor: u32 = ver_parts.next().unwrap_or(0);
        let install_date = current_yyyymmdd();

        key.set_value("DisplayName", &options.app_name)
            .map_err(|e| format!("Failed to write DisplayName: {}", e))?;
        key.set_value("DisplayVersion", &options.app_version)
            .map_err(|e| format!("Failed to write DisplayVersion: {}", e))?;
        let _ = key.set_value("VersionMajor", &ver_major);
        let _ = key.set_value("VersionMinor", &ver_minor);
        let _ = key.set_value("Publisher", &options.publisher);
        let _ = key.set_value("DisplayIcon", &icon_path);
        key.set_value("InstallLocation", &options.install_dir)
            .map_err(|e| format!("Failed to write InstallLocation: {}", e))?;
        let _ = key.set_value("InstallDate", &install_date);
        let _ = key.set_value(
            "UninstallString",
            &format!("\"{}\" --uninstall", uninstall_exe_path),
        );
        let _ = key.set_value(
            "QuietUninstallString",
            &format!("\"{}\" --uninstall /S", uninstall_exe_path),
        );
        let _ = key.set_value(
            "ModifyPath",
            &format!("\"{}\"", uninstall_exe_path),
        );
        let _ = key.set_value("EstimatedSize", &estimated_size_kb);
        let _ = key.set_value("NoModify", &0u32);
        let _ = key.set_value("NoRepair", &0u32);

        // Save TCI state for future `/UPDATE` and silent upgrades
        let _ = key.set_value("TciInstallScope", &scope);
        let _ = key.set_value(
            "TciDesktopShortcut",
            &(if options.create_desktop_shortcut { 1u32 } else { 0u32 }),
        );
        let _ = key.set_value(
            "TciStartMenuShortcut",
            &(if options.create_start_menu_shortcut { 1u32 } else { 0u32 }),
        );
        let _ = key.set_value(
            "TciAutostart",
            &(if options.auto_launch_on_startup { 1u32 } else { 0u32 }),
        );

        if let Some(m) = manifest {
            if let Some(ref url) = m.about_url {
                let _ = key.set_value("URLInfoAbout", url);
            }
            if let Some(ref url) = m.help_url {
                let _ = key.set_value("HelpLink", url);
            }
            if let Some(ref url) = m.update_url {
                let _ = key.set_value("URLUpdateInfo", url);
            }
        }

        // 2. Register `App Paths\<executable_name>` with ownership marker
        let app_paths_subkey = if is_dry_run() {
            format!(
                r"Software\tci-sandbox\Microsoft\Windows\CurrentVersion\App Paths\{}",
                options.executable_name
            )
        } else {
            format!(
                r"Software\Microsoft\Windows\CurrentVersion\App Paths\{}",
                options.executable_name
            )
        };
        if let Ok((ap_key, _)) = root.create_subkey(&app_paths_subkey) {
            let _ = ap_key.set_value("", &exe_path);
            let _ = ap_key.set_value("Path", &options.install_dir);
            let _ = ap_key.set_value("TciOwnerAppId", &options.app_id);
        }

        // 3. Auto-launch on startup registry (`CurrentVersion\Run`) with snapshot
        let run_path = if is_dry_run() {
            r"Software\tci-sandbox\Microsoft\Windows\CurrentVersion\Run"
        } else {
            r"Software\Microsoft\Windows\CurrentVersion\Run"
        };
        if let Ok(existing_run) = root.open_subkey_with_flags(run_path, KEY_READ) {
            snapshot.previous_run_value = existing_run.get_value::<String, _>(&options.app_name).ok();
        }
        if options.auto_launch_on_startup {
            if let Ok((run_key, _)) = root.create_subkey(run_path) {
                run_key
                    .set_value(&options.app_name, &format!("\"{}\"", exe_path))
                    .map_err(|e| format!("Failed to write Run key: {}", e))?;
            }
        } else if let Ok(run_key) = root.open_subkey_with_flags(run_path, KEY_WRITE) {
            let _ = run_key.delete_value(&options.app_name);
        }

        // 4. Register file associations and deep-link URL schemes with pre-mutation snapshots
        if let Some(m) = manifest {
            let hive_name = if use_hklm { "HKLM" } else { "HKCU" };
            if !m.file_associations.is_empty() {
                snapshot.file_associations = register_file_associations_with_snapshot(
                    &root,
                    &m.app_id,
                    &exe_path,
                    &m.file_associations,
                )?;
            }
            if !m.url_schemes.is_empty() {
                snapshot.url_schemes = register_url_schemes_with_snapshot(
                    &root,
                    hive_name,
                    &m.app_id,
                    &m.app_name,
                    &exe_path,
                    &m.url_schemes,
                )?;
            }
            let should_add_path = options.add_to_path.unwrap_or(m.add_to_path);
            if should_add_path && !is_dry_run() {
                snapshot.added_to_path = add_dir_to_user_path(&options.install_dir)?;
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = manifest;
        let _ = total_size_bytes;
    }

    Ok(snapshot)
}

#[cfg(target_os = "windows")]
fn register_file_associations_with_snapshot(
    root: &RegKey,
    app_id: &str,
    exe_path: &str,
    associations: &[FileAssociation],
) -> Result<Vec<FileAssociationSnapshot>, String> {
    validate_registry_exe_path(exe_path)?;
    let classes_prefix = classes_prefix_for_mode();
    let mut snapshots = Vec::new();

    for assoc in associations {
        if assoc.ext.trim().is_empty() {
            continue;
        }
        let clean_ext = normalize_and_validate_file_extension(&assoc.ext)?;
        let prog_id = format!("{}.{}", app_id, clean_ext);
        let ext_key_path = format!(r"{}\.{}", classes_prefix, clean_ext);

        let mut prev_default: Option<String> = None;
        let mut prev_content_type: Option<String> = None;
        if let Ok(existing_ext) = root.open_subkey_with_flags(&ext_key_path, KEY_READ) {
            prev_default = existing_ext.get_value::<String, _>("").ok();
            prev_content_type = existing_ext.get_value::<String, _>("Content Type").ok();
        }
        // Avoid recording our own ProgID as previous_default during an upgrade/repair
        if prev_default.as_deref() == Some(prog_id.as_str()) {
            prev_default = None;
        }

        let (ext_key, _) = root
            .create_subkey(&ext_key_path)
            .map_err(|e| format!("Failed creating extension key '{}': {}", ext_key_path, e))?;
        ext_key
            .set_value("", &prog_id)
            .map_err(|e| format!("Failed setting default ProgID on '{}': {}", ext_key_path, e))?;
        if let Some(ref mime) = assoc.mime_type {
            let _ = ext_key.set_value("Content Type", mime);
        }
        if let Ok((ow_key, _)) = ext_key.create_subkey("OpenWithProgids") {
            let _ = ow_key.set_value(&prog_id, &"");
        }

        let prog_key_path = format!(r"{}\{}", classes_prefix, prog_id);
        let (prog_key, _) = root
            .create_subkey(&prog_key_path)
            .map_err(|e| format!("Failed creating ProgID key '{}': {}", prog_key_path, e))?;
        let desc = assoc.description.as_deref().unwrap_or(&assoc.name);
        let _ = prog_key.set_value("", &desc);
        let _ = prog_key.set_value("TciOwnerAppId", &app_id);
        if let Ok((icon_key, _)) = prog_key.create_subkey("DefaultIcon") {
            let _ = icon_key.set_value("", &format!("\"{}\",0", exe_path));
        }
        if let Ok((cmd_key, _)) = prog_key.create_subkey(r"shell\open\command") {
            cmd_key
                .set_value("", &format!("\"{}\" \"%1\"", exe_path))
                .map_err(|e| format!("Failed setting command for '{}': {}", prog_id, e))?;
        }

        snapshots.push(FileAssociationSnapshot {
            ext: clean_ext.to_string(),
            prog_id,
            previous_default: prev_default,
            previous_content_type: prev_content_type,
        });
    }

    notify_shell_associations_changed();
    Ok(snapshots)
}

#[cfg(target_os = "windows")]
fn register_url_schemes_with_snapshot(
    root: &RegKey,
    hive_name: &str,
    app_id: &str,
    app_name: &str,
    exe_path: &str,
    schemes: &[String],
) -> Result<Vec<UrlSchemeSnapshot>, String> {
    validate_registry_exe_path(exe_path)?;
    let classes_prefix = classes_prefix_for_mode();
    let mut snapshots = Vec::new();

    for scheme in schemes {
        if scheme.trim().is_empty() {
            continue;
        }
        let clean = normalize_and_validate_url_scheme(scheme)?;
        let scheme_path = format!(r"{}\{}", classes_prefix, clean);

        let mut created_by_tci = true;
        let mut previous_owner_app_id = None;
        let mut previous_default = None;
        let mut previous_icon = None;
        let mut previous_command = None;

        if let Ok(existing_key) = root.open_subkey_with_flags(&scheme_path, KEY_READ) {
            let existing_owner: Option<String> = existing_key.get_value("TciOwnerAppId").ok();
            if existing_owner.as_deref() != Some(app_id) {
                created_by_tci = false;
                previous_owner_app_id = existing_owner;
                previous_default = existing_key.get_value::<String, _>("").ok();
                if let Ok(icon_k) = existing_key.open_subkey("DefaultIcon") {
                    previous_icon = icon_k.get_value::<String, _>("").ok();
                }
                if let Ok(cmd_k) = existing_key.open_subkey(r"shell\open\command") {
                    previous_command = cmd_k.get_value::<String, _>("").ok();
                }
            }
        }

        let (s_key, _) = root
            .create_subkey(&scheme_path)
            .map_err(|e| format!("Failed creating URL scheme key '{}': {}", scheme_path, e))?;
        let _ = s_key.set_value("", &format!("URL:{} Protocol", app_name));
        let _ = s_key.set_value("URL Protocol", &"");
        // Always stamp current owner so uninstalling a prior owner never deletes our registration
        let _ = s_key.set_value("TciOwnerAppId", &app_id);
        if let Ok((icon_key, _)) = s_key.create_subkey("DefaultIcon") {
            let _ = icon_key.set_value("", &format!("\"{}\",0", exe_path));
        }
        if let Ok((cmd_key, _)) = s_key.create_subkey(r"shell\open\command") {
            cmd_key
                .set_value("", &format!("\"{}\" \"%1\"", exe_path))
                .map_err(|e| format!("Failed setting URL scheme command '{}': {}", clean, e))?;
        }

        // Prevent stale per-user HKCU entry from silently shadowing per-machine HKLM registration
        if hive_name.eq_ignore_ascii_case("HKLM") && !is_dry_run() {
            let hkcu = RegKey::predef(HKEY_CURRENT_USER);
            if let Ok(hkcu_key) = hkcu.open_subkey_with_flags(&scheme_path, KEY_READ) {
                let hkcu_owner: Option<String> = hkcu_key.get_value("TciOwnerAppId").ok();
                drop(hkcu_key);
                if hkcu_owner.as_deref() == Some(app_id) {
                    let _ = hkcu.delete_subkey_all(&scheme_path);
                }
            }
        }

        snapshots.push(UrlSchemeSnapshot {
            scheme: clean,
            hive: hive_name.to_string(),
            created_by_tci,
            previous_owner_app_id,
            previous_default,
            previous_command,
            previous_icon,
        });
    }

    Ok(snapshots)
}

#[cfg(target_os = "windows")]
fn notify_shell_associations_changed() {
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED as i32,
            SHCNF_IDLIST,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
}

#[cfg(target_os = "windows")]
pub fn add_dir_to_user_path(install_dir: &str) -> Result<bool, String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (env_key, _) = hkcu
        .create_subkey("Environment")
        .map_err(|e| e.to_string())?;
    let current_path: String = env_key.get_value("Path").unwrap_or_default();
    let norm_target = install_dir.trim_end_matches('\\').to_lowercase();
    let already_in = current_path
        .split(';')
        .any(|p| p.trim().trim_end_matches('\\').to_lowercase() == norm_target);
    if !already_in {
        let new_path = if current_path.trim().is_empty() {
            install_dir.to_string()
        } else if current_path.ends_with(';') {
            format!("{}{}", current_path, install_dir)
        } else {
            format!("{};{}", current_path, install_dir)
        };
        env_key
            .set_value("Path", &new_path)
            .map_err(|e| e.to_string())?;
        broadcast_environment_change();
        return Ok(true);
    }
    Ok(false)
}

#[cfg(target_os = "windows")]
pub fn remove_dir_from_user_path(install_dir: &str) {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(env_key) = hkcu.open_subkey_with_flags("Environment", KEY_READ | KEY_WRITE) {
        if let Ok(current_path) = env_key.get_value::<String, _>("Path") {
            let norm_target = install_dir.trim_end_matches('\\').to_lowercase();
            let filtered: Vec<&str> = current_path
                .split(';')
                .filter(|p| {
                    let clean = p.trim().trim_end_matches('\\').to_lowercase();
                    !clean.is_empty() && clean != norm_target
                })
                .collect();
            let new_path = filtered.join(";");
            if new_path != current_path {
                let _ = env_key.set_value("Path", &new_path);
                broadcast_environment_change();
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn broadcast_environment_change() {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };
    let mut env_wide: Vec<u16> = std::ffi::OsStr::new("Environment").encode_wide().collect();
    env_wide.push(0);
    unsafe {
        let mut result: usize = 0;
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            env_wide.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            2000,
            &mut result,
        );
    }
}

pub fn remove_uninstall_entry(app_id: &str, app_name: &str) -> Result<(), String> {
    remove_full_registry_entries(app_id, app_name, None, &[], &[], None)
}

#[cfg(target_os = "windows")]
fn classes_prefix_for_mode() -> &'static str {
    if is_dry_run() {
        r"Software\tci-sandbox\Classes"
    } else {
        r"Software\Classes"
    }
}

#[cfg(target_os = "windows")]
fn hives_for_scope(install_scope: Option<&str>) -> Vec<(&'static str, RegKey)> {
    if is_dry_run() {
        return vec![("HKCU", RegKey::predef(HKEY_CURRENT_USER))];
    }
    match install_scope {
        Some(s) if s.eq_ignore_ascii_case("perUser") => {
            vec![("HKCU", RegKey::predef(HKEY_CURRENT_USER))]
        }
        Some(s) if s.eq_ignore_ascii_case("perMachine") => {
            vec![("HKLM", RegKey::predef(HKEY_LOCAL_MACHINE))]
        }
        _ => vec![
            ("HKCU", RegKey::predef(HKEY_CURRENT_USER)),
            ("HKLM", RegKey::predef(HKEY_LOCAL_MACHINE)),
        ],
    }
}

#[cfg(target_os = "windows")]
#[allow(clippy::too_many_arguments)]
fn remove_classes_entries_with_snapshot(
    root: &RegKey,
    hive_name: &str,
    classes_prefix: &str,
    app_id: &str,
    executable_name: Option<&str>,
    install_dir: Option<&str>,
    url_schemes: &[String],
    file_associations: &[String],
    snapshot: Option<&RegistrySnapshot>,
) {
    for scheme in url_schemes {
        let Ok(clean) = normalize_and_validate_url_scheme(scheme) else {
            continue;
        };
        let scheme_path = format!(r"{}\{}", classes_prefix, clean);
        let snap = snapshot.and_then(|s| {
            s.url_schemes
                .iter()
                .find(|u| u.scheme.eq_ignore_ascii_case(&clean))
        });

        if let Some(u_snap) = snap {
            if !u_snap.hive.is_empty() && !u_snap.hive.eq_ignore_ascii_case(hive_name) {
                continue;
            }
        }

        if let Ok(s_key) = root.open_subkey_with_flags(&scheme_path, KEY_READ | KEY_WRITE) {
            let owner: Option<String> = s_key.get_value("TciOwnerAppId").ok();
            if owner.as_deref() != Some(app_id) {
                continue;
            }

            if executable_name.is_some() {
                let current_cmd = s_key
                    .open_subkey(r"shell\open\command")
                    .ok()
                    .and_then(|k| k.get_value::<String, _>("").ok())
                    .unwrap_or_default();
                if !command_targets_our_executable(&current_cmd, executable_name, install_dir) {
                    continue;
                }
            }

            if let Some(u_snap) = snap.filter(|u| !u.created_by_tci) {
                if let Some(ref prev_def) = u_snap.previous_default {
                    if is_safe_restored_reg_value(prev_def) {
                        let _ = s_key.set_value("", prev_def);
                    }
                }
                if let Some(ref prev_owner) = u_snap.previous_owner_app_id {
                    if is_safe_restored_reg_value(prev_owner) {
                        let _ = s_key.set_value("TciOwnerAppId", prev_owner);
                    }
                } else {
                    let _ = s_key.delete_value("TciOwnerAppId");
                }
                if let Some(ref prev_icon) = u_snap.previous_icon {
                    if is_safe_restored_reg_value(prev_icon) {
                        if let Ok(ik) = s_key.open_subkey_with_flags("DefaultIcon", KEY_WRITE) {
                            let _ = ik.set_value("", prev_icon);
                        }
                    }
                }
                if let Some(ref prev_cmd) = u_snap.previous_command {
                    if is_safe_restored_reg_value(prev_cmd) {
                        if let Ok(ck) =
                            s_key.open_subkey_with_flags(r"shell\open\command", KEY_WRITE)
                        {
                            let _ = ck.set_value("", prev_cmd);
                        }
                    }
                }
            } else {
                drop(s_key);
                let _ = root.delete_subkey_all(&scheme_path);
            }
        }
    }

    for ext in file_associations {
        let Ok(clean_ext) = normalize_and_validate_file_extension(ext) else {
            continue;
        };
        let prog_id = format!("{}.{}", app_id, clean_ext);
        let prog_key_path = format!(r"{}\{}", classes_prefix, prog_id);
        let _ = root.delete_subkey_all(&prog_key_path);

        let ext_key_path = format!(r"{}\.{}", classes_prefix, clean_ext);
        if let Ok(ext_key) = root.open_subkey_with_flags(&ext_key_path, KEY_READ | KEY_WRITE) {
            if let Ok(ow_key) = ext_key.open_subkey_with_flags("OpenWithProgids", KEY_WRITE) {
                let _ = ow_key.delete_value(&prog_id);
            }
            let current_default: Option<String> = ext_key.get_value("").ok();
            if current_default.as_deref() == Some(prog_id.as_str()) {
                let snap = snapshot.and_then(|s| {
                    s.file_associations
                        .iter()
                        .find(|a| a.ext.eq_ignore_ascii_case(&clean_ext))
                });
                match snap.and_then(|a| a.previous_default.as_deref()) {
                    Some(prev) if is_safe_restored_reg_value(prev) => {
                        let _ = ext_key.set_value("", &prev);
                    }
                    _ => {
                        let _ = ext_key.delete_value("");
                    }
                }
                if let Some(prev_ct) = snap
                    .and_then(|a| a.previous_content_type.as_deref())
                    .filter(|ct| is_safe_restored_reg_value(ct))
                {
                    let _ = ext_key.set_value("Content Type", &prev_ct);
                }
            }
        }
    }
}

/// Removes URL schemes and file associations that existed in a previous install
/// manifest but are no longer declared in the upgraded manifest, strictly scoped to `install_scope`.
pub fn remove_stale_registrations_scoped(
    app_id: &str,
    install_scope: Option<&str>,
    old_schemes: &[String],
    new_schemes: &[String],
    old_assocs: &[String],
    new_assocs: &[String],
    snapshot: Option<&RegistrySnapshot>,
) {
    let norm_scheme = |s: &str| {
        s.trim()
            .trim_end_matches("://")
            .trim_end_matches(':')
            .to_ascii_lowercase()
    };
    let norm_ext = |e: &str| e.trim().trim_start_matches('.').to_ascii_lowercase();

    let new_scheme_set: std::collections::HashSet<String> = new_schemes
        .iter()
        .map(|s| norm_scheme(s))
        .filter(|s| !s.is_empty())
        .collect();
    let new_assoc_set: std::collections::HashSet<String> = new_assocs
        .iter()
        .map(|e| norm_ext(e))
        .filter(|e| !e.is_empty())
        .collect();

    let stale_schemes: Vec<String> = old_schemes
        .iter()
        .filter(|s| {
            let k = norm_scheme(s);
            !k.is_empty() && !new_scheme_set.contains(&k)
        })
        .cloned()
        .collect();
    let stale_assocs: Vec<String> = old_assocs
        .iter()
        .filter(|e| {
            let k = norm_ext(e);
            !k.is_empty() && !new_assoc_set.contains(&k)
        })
        .cloned()
        .collect();

    if stale_schemes.is_empty() && stale_assocs.is_empty() {
        return;
    }

    #[cfg(target_os = "windows")]
    {
        let classes_prefix = classes_prefix_for_mode();
        for (hive_name, root) in hives_for_scope(install_scope) {
            remove_classes_entries_with_snapshot(
                &root,
                hive_name,
                classes_prefix,
                app_id,
                None,
                None,
                &stale_schemes,
                &stale_assocs,
                snapshot,
            );
        }
        if !stale_assocs.is_empty() {
            notify_shell_associations_changed();
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app_id, install_scope, snapshot);
    }
}

/// Backward-compatible wrapper around `remove_stale_registrations_scoped`.
pub fn remove_stale_registrations(
    app_id: &str,
    old_schemes: &[String],
    new_schemes: &[String],
    old_assocs: &[String],
    new_assocs: &[String],
) {
    remove_stale_registrations_scoped(
        app_id,
        None,
        old_schemes,
        new_schemes,
        old_assocs,
        new_assocs,
        None,
    );
}

#[allow(clippy::too_many_arguments)]
pub fn restore_and_remove_registry_entries(
    app_id: &str,
    app_name: &str,
    install_scope: Option<&str>,
    executable_name: Option<&str>,
    url_schemes: &[String],
    file_associations: &[String],
    install_dir: Option<&str>,
    snapshot: Option<&RegistrySnapshot>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let classes_prefix = classes_prefix_for_mode();
        let run_path = if is_dry_run() {
            r"Software\tci-sandbox\Microsoft\Windows\CurrentVersion\Run"
        } else {
            r"Software\Microsoft\Windows\CurrentVersion\Run"
        };

        let effective_scope = install_scope.or_else(|| snapshot.map(|s| s.install_scope.as_str()));
        for (hive_name, root) in hives_for_scope(effective_scope) {
            let uninstall_path = uninstall_subkey_path(app_id);
            let _ = root.delete_subkey_all(&uninstall_path);

            if let Ok(run_key) = root.open_subkey_with_flags(run_path, KEY_READ | KEY_WRITE) {
                let should_delete_run = match (
                    run_key.get_value::<String, _>(app_name).ok(),
                    install_dir,
                ) {
                    (Some(val), Some(dir)) => {
                        val.to_ascii_lowercase().contains(&dir.trim_end_matches('\\').to_ascii_lowercase())
                    }
                    (Some(_), None) => true,
                    (None, _) => false,
                };
                if should_delete_run {
                    if let Some(prev) = snapshot.and_then(|s| s.previous_run_value.as_deref()) {
                        let _ = run_key.set_value(app_name, &prev);
                    } else {
                        let _ = run_key.delete_value(app_name);
                    }
                }
            }

            if let Some(exe) = executable_name {
                let app_paths_subkey = if is_dry_run() {
                    format!(
                        r"Software\tci-sandbox\Microsoft\Windows\CurrentVersion\App Paths\{}",
                        exe
                    )
                } else {
                    format!(
                        r"Software\Microsoft\Windows\CurrentVersion\App Paths\{}",
                        exe
                    )
                };
                let can_delete_app_paths = if let Ok(ap_key) = root.open_subkey(&app_paths_subkey) {
                    let owner: Option<String> = ap_key.get_value("TciOwnerAppId").ok();
                    let default_val: Option<String> = ap_key.get_value("").ok();
                    owner.as_deref() == Some(app_id)
                        || match (default_val, install_dir) {
                            (Some(v), Some(d)) => v
                                .to_ascii_lowercase()
                                .contains(&d.trim_end_matches('\\').to_ascii_lowercase()),
                            _ => false,
                        }
                } else {
                    false
                };
                if can_delete_app_paths {
                    let _ = root.delete_subkey_all(&app_paths_subkey);
                }
            }

            remove_classes_entries_with_snapshot(
                &root,
                hive_name,
                classes_prefix,
                app_id,
                executable_name,
                install_dir,
                url_schemes,
                file_associations,
                snapshot,
            );
        }

        if let Some(dir) = install_dir {
            let remove_path = snapshot.map(|s| s.added_to_path).unwrap_or(true);
            if remove_path && !is_dry_run() {
                remove_dir_from_user_path(dir);
            }
        }

        if !file_associations.is_empty() {
            notify_shell_associations_changed();
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (
            app_id,
            app_name,
            install_scope,
            executable_name,
            url_schemes,
            file_associations,
            install_dir,
            snapshot,
        );
    }

    Ok(())
}

pub fn remove_full_registry_entries(
    app_id: &str,
    app_name: &str,
    executable_name: Option<&str>,
    url_schemes: &[String],
    file_associations: &[String],
    install_dir: Option<&str>,
) -> Result<(), String> {
    restore_and_remove_registry_entries(
        app_id,
        app_name,
        None,
        executable_name,
        url_schemes,
        file_associations,
        install_dir,
        None,
    )
}

fn current_yyyymmdd() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Civil date from Unix days (Howard Hinnant's algorithm)
    let z = (secs / 86400) as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{:04}{:02}{:02}", year, m, d)
}
