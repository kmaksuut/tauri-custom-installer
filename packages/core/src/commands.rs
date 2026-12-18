use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Channel;
use crate::certs::install_certificate_file_with_policy;
use crate::disk::{
    get_default_install_dir, get_program_files_dir, normalize_selected_folder, validate_path,
};
use crate::extractor::{
    cleanup_stale_upgrade_files, extract_from_best_source_staged, get_authoritative_manifest,
    read_install_manifest, request_cancel, sanitize_archive_entry_path, write_install_manifest,
};
use crate::footer::write_stripped_uninstaller;
use crate::models::{
    AppManifest, HookAction, HookErrorPolicy, InstallManifest, InstallOptions, InstallProgress,
    InstalledCertificateEntry, PathValidation, RunningProcessInfo, SystemInfo, UninstallOptions,
    UninstallProgress,
};
use crate::process::{check_running_process_in_dir, close_running_app_processes_strict};
use crate::registry::{
    check_existing_installation_with_name, determine_install_action, is_dry_run,
    register_full_installation_with_snapshot, remove_stale_registrations_scoped,
};
use crate::safe_fs::{
    atomic_write_file, is_reparse_point, lock_verified_executable, safe_create_dir_all,
    safe_create_file, safe_open_read, verify_path_contained_no_reparse,
};
use crate::shortcuts::{
    create_shortcut_with_aumid, get_desktop_dir, get_start_menu_dir, pick_folder_dialog,
};
use crate::transaction::{HookRegistryUndoEntry, InstallTransaction, RegistryValueBackup};
use crate::uninstaller::{execute_uninstallation, verify_dir_ownership};

static LAST_INSTALLED_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static INSTALL_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

pub fn is_install_in_progress() -> bool {
    INSTALL_IN_PROGRESS.load(std::sync::atomic::Ordering::SeqCst)
}

pub fn detect_uninstall_mode() -> bool {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| {
        a.eq_ignore_ascii_case("--uninstall")
            || a.eq_ignore_ascii_case("/uninstall")
            || a.eq_ignore_ascii_case("-u")
    }) {
        return true;
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(stem) = exe_path.file_stem() {
            let name = stem.to_string_lossy().to_lowercase();
            if name.starts_with("uninstall") {
                return true;
            }
        }
    }

    false
}

pub fn detect_passive_mode() -> bool {
    std::env::args().any(|a| {
        a.eq_ignore_ascii_case("/P")
            || a.eq_ignore_ascii_case("/PASSIVE")
            || a.eq_ignore_ascii_case("--passive")
    })
}

pub fn detect_os_locale() -> String {
    for arg in std::env::args() {
        if let Some(lang) = arg
            .strip_prefix("/LANG=")
            .or_else(|| arg.strip_prefix("--lang="))
        {
            let trimmed = lang.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Globalization::GetUserDefaultLocaleName;
        let mut buf = [0u16; 85];
        unsafe {
            let len = GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32);
            if len > 1 {
                let s = String::from_utf16_lossy(&buf[..(len as usize - 1)]);
                if !s.is_empty() {
                    return s;
                }
            }
        }
    }

    std::env::var("LANG")
        .unwrap_or_else(|_| "en-US".to_string())
        .split('.')
        .next()
        .unwrap_or("en-US")
        .replace('_', "-")
}

pub fn is_process_elevated() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0 {
                let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
                let mut ret_len: u32 = 0;
                let ok = GetTokenInformation(
                    token,
                    TokenElevation,
                    &mut elevation as *mut _ as *mut _,
                    std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                    &mut ret_len,
                );
                CloseHandle(token);
                if ok != 0 {
                    return elevation.TokenIsElevated != 0;
                }
            }
        }
        false
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// Triggers a Windows UAC elevation prompt to relaunch the current installer executable
/// with Administrator privileges (`ShellExecuteW` with `"runas"` verb).
#[tauri::command]
pub fn request_elevation() -> Result<(), String> {
    if is_process_elevated() {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Failed locating current executable: {}", e))?;

        let raw_args: Vec<String> = std::env::args().skip(1).collect();
        let params_str = raw_args
            .iter()
            .map(|a| {
                if a.contains(' ') || a.contains('"') {
                    format!("\"{}\"", a.replace('"', "\\\""))
                } else {
                    a.clone()
                }
            })
            .collect::<Vec<_>>()
            .join(" ");

        let to_wide = |s: &std::ffi::OsStr| -> Vec<u16> {
            let mut v: Vec<u16> = s.encode_wide().collect();
            v.push(0);
            v
        };

        let verb_w = to_wide(std::ffi::OsStr::new("runas"));
        let file_w = to_wide(exe_path.as_os_str());
        let params_w = to_wide(std::ffi::OsStr::new(&params_str));
        let params_ptr = if params_str.is_empty() {
            std::ptr::null()
        } else {
            params_w.as_ptr()
        };

        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb_w.as_ptr(),
                file_w.as_ptr(),
                params_ptr,
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res as isize) <= 32 {
            return Err(format!(
                "ELEVATION_CANCELLED: Failed to launch elevated installer (ShellExecute code {}).",
                res as isize
            ));
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("ELEVATION_UNSUPPORTED: UAC elevation is only supported on Windows.".to_string())
    }
}

pub fn detect_webview2_version() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        const WV2_CLIENT_GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

        let candidates = [
            (
                RegKey::predef(HKEY_LOCAL_MACHINE),
                format!(
                    r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{}",
                    WV2_CLIENT_GUID
                ),
            ),
            (
                RegKey::predef(HKEY_LOCAL_MACHINE),
                format!(
                    r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{}",
                    WV2_CLIENT_GUID
                ),
            ),
            (
                RegKey::predef(HKEY_CURRENT_USER),
                format!(r"Software\Microsoft\EdgeUpdate\Clients\{}", WV2_CLIENT_GUID),
            ),
        ];

        for (root, subkey) in candidates {
            if let Ok(key) = root.open_subkey(&subkey) {
                if let Ok(pv) = key.get_value::<String, _>("pv") {
                    let trimmed = pv.trim();
                    if !trimmed.is_empty() && trimmed != "0.0.0.0" {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

fn resolve_manifest(
    fallback_app_name: Option<&str>,
    fallback_app_id: Option<&str>,
    fallback_required_bytes: Option<u64>,
) -> AppManifest {
    if let Some(mut m) = get_authoritative_manifest() {
        if m.uncompressed_size_bytes == 0 {
            if let Some(req) = fallback_required_bytes {
                m.uncompressed_size_bytes = req;
            }
        }
        return m;
    }

    let mut m = AppManifest::default();
    if let Some(name) = fallback_app_name.filter(|s| !s.trim().is_empty()) {
        m.app_name = name.to_string();
    }
    if let Some(id) = fallback_app_id.filter(|s| !s.trim().is_empty()) {
        m.app_id = id.to_string();
    }
    if let Some(req) = fallback_required_bytes {
        m.uncompressed_size_bytes = req;
    }
    m
}

fn resolve_authoritative_process_dir(manifest: Option<&AppManifest>) -> Option<PathBuf> {
    if let Ok(guard) = LAST_INSTALLED_DIR.lock() {
        if let Some(ref dir) = *guard {
            return Some(dir.clone());
        }
    }

    if let Some(m) = manifest {
        if let Some(ex) = check_existing_installation_with_name(&m.app_id, Some(&m.app_name)) {
            if !ex.install_path.trim().is_empty() {
                let candidate = PathBuf::from(ex.install_path.trim());
                if verify_dir_ownership(&candidate, &m.app_id, &m.executable_name).is_ok() {
                    return Some(candidate);
                }
            }
        }
        if detect_uninstall_mode() {
            if let Ok(exe) = std::env::current_exe() {
                if let Some(parent) = exe.parent() {
                    if verify_dir_ownership(parent, &m.app_id, &m.executable_name).is_ok() {
                        return Some(parent.to_path_buf());
                    }
                }
            }
        }
    }

    None
}

#[tauri::command]
pub fn get_system_info(
    app_name: Option<String>,
    app_id: Option<String>,
    required_bytes: Option<u64>,
) -> Result<SystemInfo, String> {
    let manifest = resolve_manifest(app_name.as_deref(), app_id.as_deref(), required_bytes);
    let effective_required = if manifest.uncompressed_size_bytes > 0 {
        manifest.uncompressed_size_bytes
    } else {
        required_bytes.unwrap_or(50 * 1024 * 1024)
    };

    let default_path = if let Some(ref custom_default) = manifest.default_install_dir {
        PathBuf::from(custom_default)
    } else if manifest.install_mode.eq_ignore_ascii_case("perMachine") {
        get_program_files_dir(&manifest.app_name)
            .unwrap_or_else(|| get_default_install_dir(&manifest.app_name))
    } else {
        get_default_install_dir(&manifest.app_name)
    };

    let prog_files = get_program_files_dir(&manifest.app_name);
    let desktop = get_desktop_dir();
    let start_menu = get_start_menu_dir();

    let existing =
        check_existing_installation_with_name(&manifest.app_id, Some(&manifest.app_name));
    let is_uninstall_mode = detect_uninstall_mode();

    let mut existing_install_path = existing
        .as_ref()
        .map(|e| e.install_path.clone())
        .filter(|s| !s.is_empty());

    if existing_install_path.is_none() && is_uninstall_mode {
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(parent) = exe_path.parent() {
                existing_install_path = Some(parent.to_string_lossy().to_string());
            }
        }
    }

    let resolved_default = existing_install_path
        .clone()
        .unwrap_or_else(|| default_path.to_string_lossy().to_string());

    let validation = validate_path(&resolved_default, effective_required);
    let existing_version = existing
        .as_ref()
        .map(|e| e.version.clone())
        .filter(|s| !s.is_empty());
    let action = determine_install_action(existing_version.as_deref(), &manifest.version);

    Ok(SystemInfo {
        default_install_path: resolved_default,
        program_files_path: prog_files.map(|p| p.to_string_lossy().to_string()),
        desktop_path: desktop.map(|p| p.to_string_lossy().to_string()),
        start_menu_path: start_menu.map(|p| p.to_string_lossy().to_string()),
        available_space_bytes: validation.available_bytes,
        required_space_bytes: effective_required,
        is_elevated: is_process_elevated(),
        is_already_installed: existing.is_some(),
        existing_version,
        existing_install_path,
        existing_install_scope: existing.as_ref().map(|e| e.scope.clone()),
        action,
        is_uninstall_mode,
        is_passive_mode: detect_passive_mode(),
        locale: detect_os_locale(),
        webview2_version: detect_webview2_version(),
        manifest,
    })
}

#[tauri::command]
pub fn validate_install_path(path: String, required_bytes: Option<u64>) -> PathValidation {
    if path.len() > 1024 || path.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return PathValidation {
            is_valid: false,
            is_writable: false,
            has_enough_space: false,
            available_bytes: 0,
            required_bytes: required_bytes.unwrap_or(0),
            normalized_path: String::new(),
            error_code: Some("INVALID_PATH".to_string()),
            error_message: Some(
                "Installation path exceeds 1024 bytes or contains forbidden control characters."
                    .to_string(),
            ),
        };
    }
    let manifest = get_authoritative_manifest();
    let req = required_bytes
        .filter(|&b| b > 0)
        .or_else(|| manifest.map(|m| m.uncompressed_size_bytes))
        .unwrap_or(0);
    validate_path(&path, req)
}

#[cfg(target_os = "windows")]
fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"', '\n', '\r']) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

/// Spawns a child process at medium integrity using the desktop Explorer shell token
/// so elevated installer GUIs never launch user apps, browsers, or Explorer dialogs elevated.
#[cfg(target_os = "windows")]
pub fn spawn_de_elevated_process(
    exe_path: &Path,
    args: &[String],
    current_dir: Option<&Path>,
) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows_sys::Win32::Security::{
        DuplicateTokenEx, SecurityImpersonation, TokenPrimary, TOKEN_ADJUST_DEFAULT,
        TOKEN_ADJUST_SESSIONID, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessWithTokenW, OpenProcess, OpenProcessToken, CREATE_UNICODE_ENVIRONMENT,
        LOGON_WITH_PROFILE, PROCESS_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, STARTUPINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetShellWindow, GetWindowThreadProcessId};

    let to_wide = |s: &OsStr| -> Vec<u16> {
        let mut v: Vec<u16> = s.encode_wide().collect();
        v.push(0);
        v
    };

    unsafe {
        let shell_hwnd = GetShellWindow();
        if shell_hwnd.is_null() {
            return Err(
                "DEELEVATION_UNAVAILABLE: No interactive desktop shell found to de-elevate child process."
                    .to_string(),
            );
        }
        let mut shell_pid: u32 = 0;
        GetWindowThreadProcessId(shell_hwnd, &mut shell_pid);
        if shell_pid == 0 {
            return Err("DEELEVATION_UNAVAILABLE: Could not resolve desktop shell PID.".to_string());
        }

        let shell_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, shell_pid);
        if shell_proc.is_null() {
            let err = GetLastError();
            return Err(format!(
                "DEELEVATION_UNAVAILABLE: Failed opening desktop shell process (Win32 error {}).",
                err
            ));
        }

        let mut shell_token: HANDLE = std::ptr::null_mut();
        let ok_tok = OpenProcessToken(shell_proc, TOKEN_DUPLICATE, &mut shell_token);
        let tok_err = if ok_tok == 0 { GetLastError() } else { 0 };
        CloseHandle(shell_proc);
        if ok_tok == 0 || shell_token.is_null() {
            return Err(format!(
                "DEELEVATION_UNAVAILABLE: Failed opening desktop shell token (Win32 error {}).",
                tok_err
            ));
        }

        let mut primary_token: HANDLE = std::ptr::null_mut();
        let desired_access = TOKEN_QUERY
            | TOKEN_DUPLICATE
            | TOKEN_ASSIGN_PRIMARY
            | TOKEN_ADJUST_DEFAULT
            | TOKEN_ADJUST_SESSIONID;
        let ok_dup = DuplicateTokenEx(
            shell_token,
            desired_access,
            std::ptr::null(),
            SecurityImpersonation,
            TokenPrimary,
            &mut primary_token,
        );
        let dup_err = if ok_dup == 0 { GetLastError() } else { 0 };
        CloseHandle(shell_token);
        if ok_dup == 0 || primary_token.is_null() {
            return Err(format!(
                "DEELEVATION_UNAVAILABLE: Failed duplicating shell token (Win32 error {}).",
                dup_err
            ));
        }

        // Build sorted UTF-16 environment block excluding elevated WEBVIEW2_USER_DATA_FOLDER
        let mut env_pairs: Vec<(std::ffi::OsString, std::ffi::OsString)> = std::env::vars_os()
            .filter(|(k, _)| {
                !k.to_string_lossy()
                    .eq_ignore_ascii_case("WEBVIEW2_USER_DATA_FOLDER")
            })
            .collect();
        env_pairs.sort_by(|a, b| {
            a.0.to_string_lossy()
                .to_ascii_uppercase()
                .cmp(&b.0.to_string_lossy().to_ascii_uppercase())
        });
        let mut env_block: Vec<u16> = Vec::new();
        for (k, v) in env_pairs {
            env_block.extend(k.encode_wide());
            env_block.push(b'=' as u16);
            env_block.extend(v.encode_wide());
            env_block.push(0);
        }
        env_block.push(0);

        let exe_str = exe_path.to_string_lossy();
        let mut cmd_parts = vec![quote_windows_arg(&exe_str)];
        for a in args {
            cmd_parts.push(quote_windows_arg(a));
        }
        let cmd_str = cmd_parts.join(" ");
        let mut cmd_wide = to_wide(OsStr::new(&cmd_str));
        let exe_wide = to_wide(exe_path.as_os_str());
        let cwd_wide = current_dir.map(|d| to_wide(d.as_os_str()));
        let cwd_ptr = cwd_wide
            .as_ref()
            .map(|w| w.as_ptr())
            .unwrap_or(std::ptr::null());

        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();

        let ok_spawn = CreateProcessWithTokenW(
            primary_token,
            LOGON_WITH_PROFILE,
            exe_wide.as_ptr(),
            cmd_wide.as_mut_ptr(),
            CREATE_UNICODE_ENVIRONMENT,
            env_block.as_ptr() as *const core::ffi::c_void,
            cwd_ptr,
            &si,
            &mut pi,
        );
        let spawn_err = if ok_spawn == 0 { GetLastError() } else { 0 };
        CloseHandle(primary_token);

        if ok_spawn == 0 {
            return Err(format!(
                "DEELEVATION_FAILED: CreateProcessWithTokenW failed (Win32 error {}).",
                spawn_err
            ));
        }
        if !pi.hThread.is_null() {
            CloseHandle(pi.hThread);
        }
        if !pi.hProcess.is_null() {
            CloseHandle(pi.hProcess);
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn pick_folder_de_elevated(initial_path: Option<&str>) -> Result<Option<String>, String> {
    use std::ffi::OsStr;
    use std::io::Read;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, LocalFree, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_INBOUND;
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
    };

    const ERROR_PIPE_CONNECTED: u32 = 535;
    const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
    const PIPE_REJECT_REMOTE_CLIENTS_FLAG: u32 = 0x0000_0008;

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Failed locating current executable: {}", e))?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pipe_name = format!(r"\\.\pipe\tci-picker-{}-{}", std::process::id(), nonce);
    let pipe_wide: Vec<u16> = OsStr::new(&pipe_name)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    // Allow SYSTEM, Administrators, and Interactive User (medium-integrity picker) write access
    let sddl_w: Vec<u16> = OsStr::new("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GW;;;IU)")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let ok_sd = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_w.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            std::ptr::null_mut(),
        )
    };
    if ok_sd == 0 || sd.is_null() {
        return Err("Failed creating named pipe security descriptor for folder picker.".to_string());
    }

    let sa = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd,
        bInheritHandle: 0,
    };
    let h_pipe = unsafe {
        CreateNamedPipeW(
            pipe_wide.as_ptr(),
            PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS_FLAG,
            1,
            4096,
            4096,
            0,
            &sa,
        )
    };
    unsafe {
        LocalFree(sd as _);
    }
    if h_pipe.is_null() || h_pipe == INVALID_HANDLE_VALUE {
        let err = unsafe { GetLastError() };
        return Err(format!(
            "Failed creating folder picker pipe (Win32 error {}).",
            err
        ));
    }

    let mut worker_args = vec!["--pick-folder-pipe".to_string(), pipe_name];
    if let Some(init) = initial_path {
        worker_args.push(init.to_string());
    }

    if let Err(e) = spawn_de_elevated_process(&current_exe, &worker_args, None) {
        unsafe {
            CloseHandle(h_pipe);
        }
        return Err(format!(
            "ELEVATED_DIALOG_BLOCKED: Cannot open folder picker while elevated ({}). Enter the installation path directly.",
            e
        ));
    }

    let connected = unsafe { ConnectNamedPipe(h_pipe, std::ptr::null_mut()) };
    if connected == 0 {
        let err = unsafe { GetLastError() };
        if err != ERROR_PIPE_CONNECTED {
            unsafe {
                CloseHandle(h_pipe);
            }
            return Err(format!(
                "Failed waiting for de-elevated folder picker (Win32 error {}).",
                err
            ));
        }
    }

    let mut pipe_file = unsafe { std::fs::File::from_raw_handle(h_pipe as RawHandle) };
    let mut buf = Vec::new();
    let _ = (&mut pipe_file).take(4096).read_to_end(&mut buf);
    let selected = String::from_utf8_lossy(&buf).trim().to_string();
    if selected.is_empty() {
        Ok(None)
    } else {
        Ok(Some(selected))
    }
}

#[tauri::command]
pub async fn select_folder(
    initial_path: Option<String>,
    app_name: Option<String>,
) -> Result<Option<String>, String> {
    if let Some(ref init) = initial_path {
        if init.len() > 1024 || init.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return Err(
                "INVALID_PATH: Initial path exceeds allowed length or contains invalid characters."
                    .to_string(),
            );
        }
    }
    let manifest = resolve_manifest(app_name.as_deref(), None, None);
    #[cfg(target_os = "windows")]
    let picked = if is_process_elevated() {
        pick_folder_de_elevated(initial_path.as_deref())?
    } else {
        pick_folder_dialog(initial_path.as_deref())?
    };
    #[cfg(not(target_os = "windows"))]
    let picked = pick_folder_dialog(initial_path.as_deref())?;
    Ok(picked.map(|raw| {
        let normalized = normalize_selected_folder(Path::new(&raw), &manifest.app_name);
        normalized.to_string_lossy().to_string()
    }))
}

#[tauri::command]
pub fn check_running(
    executable_name: Option<String>,
    install_dir: Option<String>,
) -> RunningProcessInfo {
    let manifest = get_authoritative_manifest();
    let exe = manifest
        .as_ref()
        .map(|m| m.executable_name.as_str())
        .filter(|s| !s.is_empty())
        .or(executable_name.as_deref())
        .unwrap_or("app.exe");

    let resolved_dir = resolve_authoritative_process_dir(manifest.as_ref()).or_else(|| {
        install_dir
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
    });

    match resolved_dir {
        Some(dir) if dir.exists() => check_running_process_in_dir(exe, Some(&dir)),
        _ => RunningProcessInfo {
            is_running: false,
            process_ids: Vec::new(),
            process_names: Vec::new(),
        },
    }
}

#[tauri::command]
pub fn kill_running(
    pids: Option<Vec<u32>>,
    _executable_name: Option<String>,
    _install_dir: Option<String>,
) -> Result<(), String> {
    if pids.as_ref().map(|v| v.len() > 256).unwrap_or(false) {
        return Err("INVALID_ARGUMENT: Too many process IDs provided.".to_string());
    }
    let _ = pids; // Ignore untrusted PIDs and install_dir from IPC!
    let manifest = get_authoritative_manifest();
    let exe = manifest
        .as_ref()
        .map(|m| m.executable_name.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "SECURITY: Cannot terminate processes without an authoritative manifest.".to_string()
        })?;

    let dir = resolve_authoritative_process_dir(manifest.as_ref()).ok_or_else(|| {
        "UNVERIFIED_TARGET: Cannot determine verified installation directory for process termination."
            .to_string()
    })?;

    close_running_app_processes_strict(exe, &dir)
}

/// Validates IPC payload size & control-character bounds on `InstallOptions` before
/// accessing the filesystem or launching installation side effects.
pub fn validate_install_options_bounds(options: &InstallOptions) -> Result<(), String> {
    let trimmed_dir = options.install_dir.trim();
    if trimmed_dir.is_empty()
        || trimmed_dir.len() > 1024
        || trimmed_dir.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Err(
            "INVALID_PATH: Installation directory is empty, exceeds 1024 bytes, or contains invalid control characters."
                .to_string(),
        );
    }
    if let Some(ref comps) = options.selected_components {
        if comps.len() > 64 {
            return Err("INVALID_ARGUMENT: Too many selected components (max 64).".to_string());
        }
        if comps.iter().any(|c| c.len() > 128) {
            return Err(
                "INVALID_ARGUMENT: Selected component identifier exceeds 128 bytes.".to_string(),
            );
        }
    }
    if let Some(ref ob) = options.onboarding_data {
        let serialized = serde_json::to_vec(ob)
            .map_err(|e| format!("INVALID_ARGUMENT: Invalid onboarding data payload: {}", e))?;
        if serialized.len() > 65_536 {
            return Err(
                "INVALID_ARGUMENT: Onboarding data payload exceeds 64 KB limit.".to_string(),
            );
        }
    }
    Ok(())
}

fn abort_with_rollback(tx: InstallTransaction, err: String) -> Result<(), String> {
    let rb = tx.rollback();
    INSTALL_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);
    if rb.is_clean() {
        Err(err)
    } else {
        Err(format!("{} (ROLLBACK_INCOMPLETE: {})", err, rb.summary()))
    }
}

#[tauri::command]
pub async fn start_installation(
    options: InstallOptions,
    on_progress: Channel<InstallProgress>,
) -> Result<(), String> {
    execute_installation_flow(options, |prog| {
        let _ = on_progress.send(prog);
    })
}

pub fn execute_installation_flow<F>(
    mut options: InstallOptions,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(InstallProgress),
{
    validate_install_options_bounds(&options)?;
    let authoritative = get_authoritative_manifest();

    #[cfg(not(debug_assertions))]
    if authoritative.is_none() {
        return Err(
            "SECURITY: Missing or unverified authoritative installer manifest. Refusing to install in release mode."
                .to_string(),
        );
    }

    if let Some(ref m) = authoritative {
        // Enforce trust boundary: override metadata from authoritative manifest
        options.app_name = m.app_name.clone();
        options.app_id = m.app_id.clone();
        options.app_version = m.version.clone();
        options.publisher = m.publisher.clone();
        options.executable_name = m.executable_name.clone();
    } else {
        if options.app_version.trim().is_empty() {
            options.app_version = "1.0.0".to_string();
        }
        if options.publisher.trim().is_empty() {
            options.publisher = "Application Publisher".to_string();
        }
    }

    // Resolve effective installation scope respecting manifest policy
    let effective_scope = if let Some(ref m) = authoritative {
        if m.install_mode.eq_ignore_ascii_case("perMachine") {
            "perMachine".to_string()
        } else if m.install_mode.eq_ignore_ascii_case("perUser") {
            "perUser".to_string()
        } else {
            options
                .install_scope
                .clone()
                .filter(|s| s.eq_ignore_ascii_case("perMachine") || s.eq_ignore_ascii_case("perUser"))
                .unwrap_or_else(|| "perUser".to_string())
        }
    } else {
        options
            .install_scope
            .clone()
            .unwrap_or_else(|| "perUser".to_string())
    };
    options.install_scope = Some(effective_scope.clone());

    // Pre-flight UAC elevation check before touching disk (`TCI-10`)
    if effective_scope.eq_ignore_ascii_case("perMachine")
        && !is_dry_run()
        && !is_process_elevated()
    {
        return Err(
            "ELEVATION_REQUIRED: Administrator privileges are required for per-machine installation."
                .to_string(),
        );
    }

    let required_bytes = authoritative
        .as_ref()
        .map(|m| m.uncompressed_size_bytes)
        .unwrap_or(0);

    // 1. Validate target directory in Rust (enforces deny-list, writability, and disk space)
    let validation = validate_path(&options.install_dir, required_bytes);
    if !validation.is_valid {
        return Err(format!(
            "{}: {}",
            validation.error_code.unwrap_or_else(|| "INVALID_PATH".to_string()),
            validation
                .error_message
                .unwrap_or_else(|| "Invalid installation path.".to_string())
        ));
    }

    // 2. Check existing version for downgrade protection or upgrade cleanup
    let existing =
        check_existing_installation_with_name(&options.app_id, Some(&options.app_name));
    if let Some(ref ex) = existing {
        let action = determine_install_action(Some(&ex.version), &options.app_version);
        let allow_downgrade = authoritative
            .as_ref()
            .map(|m| m.allow_downgrade)
            .unwrap_or(false)
            || std::env::args().any(|a| a.eq_ignore_ascii_case("/ALLOWDOWNGRADE"));
        if action == "downgrade" && !allow_downgrade {
            return Err(format!(
                "DOWNGRADE_BLOCKED: Newer version ({}) is already installed.",
                ex.version
            ));
        }
    }

    let target_dir = PathBuf::from(options.install_dir.trim());
    let old_install_manifest = read_install_manifest(&target_dir, &options.app_id);

    // Close running app instances strictly inside `target_dir` before overwriting
    if target_dir.exists() {
        let _ = close_running_app_processes_strict(&options.executable_name, &target_dir);
    }

    let url_schemes = authoritative
        .as_ref()
        .map(|m| m.url_schemes.clone())
        .unwrap_or_default();
    let file_associations: Vec<String> = authoritative
        .as_ref()
        .map(|m| {
            m.file_associations
                .iter()
                .map(|a| a.ext.clone())
                .collect()
        })
        .unwrap_or_default();

    let mut tx = InstallTransaction::begin(
        target_dir.clone(),
        options.app_id.clone(),
        options.app_name.clone(),
        options.executable_name.clone(),
        effective_scope.clone(),
        url_schemes.clone(),
        file_associations.clone(),
    );

    let mut installed_certs: Vec<InstalledCertificateEntry> = Vec::new();

    // Run declarative pre-install hooks inside the transaction so failures or later errors roll them back
    if let Some(ref m) = authoritative {
        if let Some(ref hooks) = m.hooks {
            match run_declarative_hooks_in_tx(&hooks.pre_install, &target_dir, &mut tx) {
                Ok(pre_report) => {
                    installed_certs.extend(pre_report.installed_certificates);
                }
                Err(e) => {
                    return abort_with_rollback(tx, e);
                }
            }
        }
    }

    INSTALL_IN_PROGRESS.store(true, std::sync::atomic::Ordering::SeqCst);

    // 3. Stream & extract payload into a staged transaction (`TCI-04`)
    let staged = match extract_from_best_source_staged(
        &target_dir,
        authoritative.as_ref().map(|m| m.uncompressed_size_bytes),
        &mut on_progress,
    ) {
        Ok(s) => s,
        Err(e) => {
            return abort_with_rollback(tx, e);
        }
    };

    let report = staged.report.clone();
    tx.attach_staged_extraction(staged);

    // 4. Write stripped `uninstall.exe` (fatal if writing fails)
    if let Ok(current_exe) = std::env::current_exe() {
        let uninstaller_dest = target_dir.join("uninstall.exe");
        if let Err(e) = tx
            .backup_or_track_file(&uninstaller_dest)
            .and_then(|_| write_stripped_uninstaller(&current_exe, &uninstaller_dest))
        {
            return abort_with_rollback(tx, e);
        }
    }

    // 5. Save onboarding data atomically if provided
    if let Some(ref onboarding) = options.onboarding_data {
        let tci_dir = target_dir.join(".tci");
        if let Err(e) = verify_path_contained_no_reparse(&target_dir, &tci_dir) {
            return abort_with_rollback(tx, e);
        }
        match safe_create_dir_all(&target_dir, &tci_dir) {
            Ok(created_dirs) => tx.track_created_dirs(created_dirs),
            Err(e) => {
                return abort_with_rollback(tx, e);
            }
        }
        if let Ok(json) = serde_json::to_vec_pretty(onboarding) {
            let onboarding_path = tci_dir.join("onboarding.json");
            if let Err(e) = tx
                .backup_or_track_file(&onboarding_path)
                .and_then(|_| atomic_write_file(&onboarding_path, &json))
            {
                return abort_with_rollback(tx, e);
            }
        }
    }

    // 6. Create Shortcuts via native Win32 COM (with AppUserModelID)
    on_progress(InstallProgress {
        stage: "creating_shortcuts".into(),
        current_file: "Creating system shortcuts...".into(),
        files_completed: report.files.len(),
        total_files: report.files.len(),
        bytes_extracted: report.bytes_extracted,
        total_bytes: report.bytes_extracted,
        speed_bps: 0,
        eta_seconds: 0,
        percent: 96.0,
    });

    let exe_path = target_dir.join(&options.executable_name);
    let mut shortcuts_created: Vec<String> = Vec::new();
    let start_menu_folder = authoritative
        .as_ref()
        .and_then(|m| m.start_menu_folder.as_deref());

    if options.create_desktop_shortcut {
        if let Some(desktop) = get_desktop_dir() {
            let lnk_path = desktop.join(format!("{}.lnk", options.app_name));
            if let Err(e) = tx.backup_or_track_external_file(&lnk_path).and_then(|_| {
                create_shortcut_with_aumid(
                    &exe_path,
                    &lnk_path,
                    &options.app_name,
                    &target_dir,
                    Some(&options.app_id),
                )
            }) {
                return abort_with_rollback(tx, e);
            }
            let s = lnk_path.to_string_lossy().to_string();
            shortcuts_created.push(s);
        }
    }

    if options.create_start_menu_shortcut {
        if let Some(start_menu) = get_start_menu_dir() {
            let folder = match start_menu_folder {
                Some(sub) if !sub.trim().is_empty() => start_menu.join(sub.trim()),
                _ => start_menu,
            };
            let lnk_path = folder.join(format!("{}.lnk", options.app_name));
            if let Err(e) = tx.backup_or_track_external_file(&lnk_path).and_then(|_| {
                create_shortcut_with_aumid(
                    &exe_path,
                    &lnk_path,
                    &options.app_name,
                    &target_dir,
                    Some(&options.app_id),
                )
            }) {
                return abort_with_rollback(tx, e);
            }
            let s = lnk_path.to_string_lossy().to_string();
            shortcuts_created.push(s);
        }
    }

    // 7. Register in Windows Registry with pre-mutation snapshots
    on_progress(InstallProgress {
        stage: "registering".into(),
        current_file: "Registering application...".into(),
        files_completed: report.files.len(),
        total_files: report.files.len(),
        bytes_extracted: report.bytes_extracted,
        total_bytes: report.bytes_extracted,
        speed_bps: 0,
        eta_seconds: 0,
        percent: 98.0,
    });

    if let (Some(ref old_m), Some(ref m)) = (&old_install_manifest, &authoritative) {
        remove_stale_registrations_scoped(
            &options.app_id,
            Some(&effective_scope),
            &old_m.url_schemes_registered,
            &m.url_schemes,
            &old_m.file_associations_registered,
            &file_associations,
            old_m.registry_snapshot.as_ref(),
        );
    }

    let reg_snapshot = match register_full_installation_with_snapshot(
        &options,
        authoritative.as_ref(),
        report.bytes_extracted,
    ) {
        Ok(snap) => snap,
        Err(e) => {
            return abort_with_rollback(tx, e);
        }
    };
    tx.record_main_registry(reg_snapshot.clone());

    // 8. Install bundled certificates & run declarative post-install hooks
    if let Some(ref m) = authoritative {
        for cert in &m.certificates {
            match install_certificate_file_with_policy(
                &target_dir,
                &cert.path,
                &cert.store,
                &cert.scope,
                cert.sha256_thumbprint.as_deref(),
                cert.remove_on_uninstall,
                cert.allow_root_ca,
            ) {
                Ok(entry) => {
                    tx.record_certificate(entry.clone());
                    installed_certs.push(entry);
                }
                Err(e) => {
                    return abort_with_rollback(tx, e);
                }
            }
        }
        if let Some(ref hooks) = m.hooks {
            match run_declarative_hooks_in_tx(&hooks.post_install, &target_dir, &mut tx) {
                Ok(hook_report) => {
                    installed_certs.extend(hook_report.installed_certificates);
                }
                Err(e) => {
                    return abort_with_rollback(tx, e);
                }
            }
        }
    }

    // 9. Atomically write `.tci\manifest.json` (fatal if write fails!)
    let install_manifest = InstallManifest {
        app_id: options.app_id.clone(),
        app_name: options.app_name.clone(),
        version: options.app_version.clone(),
        publisher: options.publisher.clone(),
        executable_name: options.executable_name.clone(),
        install_dir: target_dir.to_string_lossy().to_string(),
        install_scope: effective_scope,
        installed_at: format!(
            "{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0)
        ),
        files: report.files.clone(),
        directories: report.directories.clone(),
        shortcuts_created,
        url_schemes_registered: url_schemes,
        file_associations_registered: file_associations,
        added_to_path: options.add_to_path.unwrap_or_else(|| {
            authoritative.as_ref().map(|m| m.add_to_path).unwrap_or(false)
        }),
        selected_components: options.selected_components.clone().unwrap_or_default(),
        create_desktop_shortcut: options.create_desktop_shortcut,
        create_start_menu_shortcut: options.create_start_menu_shortcut,
        auto_launch_on_startup: options.auto_launch_on_startup,
        installed_certificates: installed_certs,
        registry_snapshot: Some(reg_snapshot),
        window_frame: authoritative.as_ref().map(|m| m.window_frame).unwrap_or(false),
    };

    let tci_dir = target_dir.join(".tci");
    let manifest_file = tci_dir.join("manifest.json");
    if let Err(e) = verify_path_contained_no_reparse(&target_dir, &tci_dir)
        .and_then(|_| safe_create_dir_all(&target_dir, &tci_dir).map(|dirs| tx.track_created_dirs(dirs)))
        .and_then(|_| tx.backup_or_track_file(&manifest_file))
        .and_then(|_| write_install_manifest(&install_manifest))
    {
        return abort_with_rollback(tx, e);
    }

    // 10. Clean up stale files from prior version ONLY after everything succeeded, then commit transaction
    if let Some(ref old_m) = old_install_manifest {
        cleanup_stale_upgrade_files(&target_dir, old_m, &report.files);
    }
    tx.commit();

    if let Ok(mut guard) = LAST_INSTALLED_DIR.lock() {
        *guard = Some(target_dir);
    }
    INSTALL_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);

    // 11. Complete
    on_progress(InstallProgress {
        stage: "finished".into(),
        current_file: String::new(),
        files_completed: report.files.len(),
        total_files: report.files.len(),
        bytes_extracted: report.bytes_extracted,
        total_bytes: report.bytes_extracted,
        speed_bps: 0,
        eta_seconds: 0,
        percent: 100.0,
    });

    Ok(())
}

/// Validates that a `WriteRegistry` hook targets a vendor/application namespace under `Software\<Vendor>\...`
/// (or `Software\Wow6432Node\<Vendor>\...`), strictly rejecting Windows OS/COM/Shell/Policy namespaces
/// (`Microsoft`, `Classes`, `Policies`, `Clients`, `RegisteredApplications`, `ODBC`, `Khronos`, `tci-sandbox`).
pub fn is_allowed_hook_registry_key(normalized_lower_key: &str) -> bool {
    if !normalized_lower_key.starts_with("software\\")
        || normalized_lower_key.len() <= 9
        || normalized_lower_key.contains("..")
        || normalized_lower_key.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }

    let segments: Vec<&str> = normalized_lower_key.split('\\').collect();
    if segments.iter().any(|s| s.trim().is_empty()) || segments.first() != Some(&"software") {
        return false;
    }

    let vendor_idx = if segments.get(1) == Some(&"wow6432node") {
        2
    } else {
        1
    };

    let Some(&vendor_seg) = segments.get(vendor_idx) else {
        return false;
    };

    if matches!(
        vendor_seg,
        "microsoft"
            | "classes"
            | "policies"
            | "clients"
            | "registeredapplications"
            | "wow6432node"
            | "odbc"
            | "khronos"
            | "tci-sandbox"
    ) {
        return false;
    }

    let blocked_fragments = [
        "\\image file execution options",
        "\\currentversion\\run",
        "\\currentversion\\runonce",
        "\\currentversion\\runservices",
        "\\currentversion\\policies",
        "\\winlogon",
        "\\appinit_dlls",
        "\\control\\lsa",
        "\\session manager",
        "\\currentcontrolset\\services",
        "\\shell\\open\\command",
    ];
    !blocked_fragments
        .iter()
        .any(|frag| normalized_lower_key.contains(frag))
}

#[derive(Default)]
pub struct HookExecutionReport {
    pub installed_certificates: Vec<InstalledCertificateEntry>,
    pub created_files: Vec<PathBuf>,
    pub warnings: Vec<String>,
}

fn execute_single_hook(
    action: &HookAction,
    install_dir: &Path,
    report: &mut HookExecutionReport,
    tx: &mut InstallTransaction,
) -> Result<(), String> {
    match action {
        HookAction::CopyFile { from, to, .. } => {
            let clean_from = sanitize_archive_entry_path(from)
                .ok_or_else(|| format!("HOOK_ERROR: Invalid CopyFile source path '{}'.", from))?;
            let clean_to = sanitize_archive_entry_path(to)
                .ok_or_else(|| format!("HOOK_ERROR: Invalid CopyFile target path '{}'.", to))?;
            if !install_dir.exists() {
                if let Some(parent) = install_dir.parent() {
                    if is_reparse_point(parent) {
                        return Err(format!(
                            "SECURITY: Refusing to create install directory inside reparse point {:?}.",
                            parent
                        ));
                    }
                }
                std::fs::create_dir_all(install_dir).map_err(|e| {
                    format!("HOOK_ERROR: Failed creating install directory {:?}: {}", install_dir, e)
                })?;
            }
            let src = install_dir.join(clean_from);
            let dst = install_dir.join(clean_to);
            if let Some(p) = dst.parent() {
                let created_dirs = safe_create_dir_all(install_dir, p)
                    .map_err(|e| format!("HOOK_ERROR: Failed creating directory {:?}: {}", p, e))?;
                tx.track_created_dirs(created_dirs);
            }
            let mut src_file = safe_open_read(install_dir, &src)
                .map_err(|e| format!("HOOK_ERROR: Failed opening CopyFile source {:?}: {}", src, e))?;
            tx.backup_or_track_file(&dst)?;
            let mut dst_file = safe_create_file(install_dir, &dst)
                .map_err(|e| format!("HOOK_ERROR: Failed creating CopyFile target {:?}: {}", dst, e))?;
            std::io::copy(&mut src_file, &mut dst_file)
                .map_err(|e| format!("HOOK_ERROR: Failed copying {:?} to {:?}: {}", src, dst, e))?;
            dst_file
                .sync_all()
                .map_err(|e| format!("HOOK_ERROR: Failed flushing CopyFile target {:?}: {}", dst, e))?;
            report.created_files.push(dst);
            Ok(())
        }
        HookAction::RunBundledExe {
            relative_path,
            args,
            expected_exit_codes,
            ..
        } => {
            let clean_rel = sanitize_archive_entry_path(relative_path).ok_or_else(|| {
                format!(
                    "HOOK_ERROR: Invalid RunBundledExe relative path '{}'.",
                    relative_path
                )
            })?;
            let exe = install_dir.join(clean_rel);
            let exe_lock = lock_verified_executable(install_dir, &exe)
                .map_err(|e| format!("HOOK_ERROR: Bundled executable {:?} verification failed: {}", exe, e))?;
            let status = std::process::Command::new(exe_lock.path())
                .args(args)
                .current_dir(install_dir)
                .status()
                .map_err(|e| format!("HOOK_ERROR: Failed executing {:?}: {}", exe, e))?;

            let allowed_codes = expected_exit_codes.as_deref().unwrap_or(&[0]);
            let code = status.code().unwrap_or(-1);
            if !allowed_codes.contains(&code) {
                return Err(format!(
                    "HOOK_ERROR: Bundled executable {:?} exited with unexpected code {} (expected {:?}).",
                    exe, code, allowed_codes
                ));
            }
            Ok(())
        }
        HookAction::WriteRegistry {
            hive,
            key,
            name,
            value,
            ..
        } => {
            #[cfg(target_os = "windows")]
            {
                use winreg::enums::*;
                use winreg::RegKey;
                let normalized_key: String = key
                    .replace('/', "\\")
                    .split('\\')
                    .filter(|seg| !seg.is_empty())
                    .collect::<Vec<_>>()
                    .join("\\");
                let lower_key = normalized_key.to_ascii_lowercase();
                if !is_allowed_hook_registry_key(&lower_key) {
                    return Err(format!(
                        "SECURITY: Disallowed WriteRegistry hook key '{}'.",
                        key
                    ));
                }

                let (effective_hive, root, target_subkey) = if is_dry_run() {
                    let rest = normalized_key.get(9..).unwrap_or("");
                    (
                        "HKCU".to_string(),
                        RegKey::predef(HKEY_CURRENT_USER),
                        format!(r"Software\tci-sandbox\{}", rest),
                    )
                } else if hive.eq_ignore_ascii_case("HKLM") {
                    (
                        "HKLM".to_string(),
                        RegKey::predef(HKEY_LOCAL_MACHINE),
                        normalized_key,
                    )
                } else {
                    (
                        "HKCU".to_string(),
                        RegKey::predef(HKEY_CURRENT_USER),
                        normalized_key,
                    )
                };

                let previous_value = root
                    .open_subkey_with_flags(&target_subkey, KEY_READ)
                    .ok()
                    .and_then(|k| k.get_raw_value(name).ok())
                    .map(|rv| RegistryValueBackup::ExistingRaw {
                        reg_type: rv.vtype,
                        bytes: rv.bytes.into_owned(),
                    })
                    .unwrap_or(RegistryValueBackup::NotPresent);

                let (sub, disp) = root.create_subkey(&target_subkey).map_err(|e| {
                    format!(
                        "HOOK_ERROR: Failed creating registry key '{}': {}",
                        target_subkey, e
                    )
                })?;
                let key_created_by_hook = disp == REG_CREATED_NEW_KEY;
                sub.set_value(name, value).map_err(|e| {
                    if key_created_by_hook {
                        let _ = root.delete_subkey(&target_subkey);
                    }
                    format!(
                        "HOOK_ERROR: Failed writing registry value '{}' in '{}': {}",
                        name, target_subkey, e
                    )
                })?;

                tx.record_hook_registry_undo(HookRegistryUndoEntry {
                    hive: effective_hive,
                    subkey: target_subkey,
                    value_name: name.clone(),
                    key_created_by_hook,
                    previous_value,
                });
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = (hive, key, name, value, tx);
            }
            Ok(())
        }
        HookAction::InstallCertificate {
            relative_path,
            store,
            scope,
            sha256_thumbprint,
            remove_on_uninstall,
            allow_root_ca,
            ..
        } => {
            let entry = install_certificate_file_with_policy(
                install_dir,
                relative_path,
                store,
                scope,
                sha256_thumbprint.as_deref(),
                *remove_on_uninstall,
                *allow_root_ca,
            )?;
            tx.record_certificate(entry.clone());
            report.installed_certificates.push(entry);
            Ok(())
        }
    }
}

fn hook_error_policy(action: &HookAction) -> HookErrorPolicy {
    match action {
        HookAction::WriteRegistry { on_error, .. }
        | HookAction::CopyFile { on_error, .. }
        | HookAction::RunBundledExe { on_error, .. }
        | HookAction::InstallCertificate { on_error, .. } => *on_error,
    }
}

pub fn run_declarative_hooks_in_tx(
    actions: &[HookAction],
    install_dir: &Path,
    tx: &mut InstallTransaction,
) -> Result<HookExecutionReport, String> {
    if is_reparse_point(install_dir) {
        return Err("Refusing to run hooks inside a symlink/junction directory.".to_string());
    }

    let mut report = HookExecutionReport::default();

    for action in actions {
        if let Err(err) = execute_single_hook(action, install_dir, &mut report, tx) {
            match hook_error_policy(action) {
                HookErrorPolicy::Required => return Err(err),
                HookErrorPolicy::BestEffort => {
                    report.warnings.push(err);
                }
            }
        }
    }

    Ok(report)
}

pub fn run_declarative_hooks(
    actions: &[HookAction],
    install_dir: &Path,
) -> Result<HookExecutionReport, String> {
    let mut tx = InstallTransaction::begin(
        install_dir.to_path_buf(),
        String::new(),
        String::new(),
        String::new(),
        "perUser".to_string(),
        Vec::new(),
        Vec::new(),
    );
    match run_declarative_hooks_in_tx(actions, install_dir, &mut tx) {
        Ok(report) => {
            tx.commit();
            Ok(report)
        }
        Err(err) => {
            let rb = tx.rollback();
            if rb.is_clean() {
                Err(err)
            } else {
                Err(format!("{} (ROLLBACK_INCOMPLETE: {})", err, rb.summary()))
            }
        }
    }
}

#[tauri::command]
pub fn cancel_installation() -> Result<(), String> {
    request_cancel();
    Ok(())
}

/// Launches the installed application executable.
/// Security (`TCI-15`): resolves the executable path ONLY from verified installation state
/// (`LAST_INSTALLED_DIR` or ownership-verified registry install dir) + authoritative manifest,
/// completely ignoring untrusted executable paths from frontend IPC.
#[tauri::command]
pub fn launch_installed_app(_executable_path: Option<String>) -> Result<(), String> {
    let manifest = get_authoritative_manifest().ok_or_else(|| {
        "ACCESS_DENIED: Cannot launch application without an authoritative manifest.".to_string()
    })?;

    let install_dir = resolve_authoritative_process_dir(Some(&manifest))
        .ok_or_else(|| "ACCESS_DENIED: No verified installation directory found to launch.".to_string())?;

    let resolved_path = install_dir.join(&manifest.executable_name);
    let exe_lock = lock_verified_executable(&install_dir, &resolved_path)?;

    let mut launch_args: Vec<String> = Vec::new();
    let onboarding_file = install_dir.join(".tci").join("onboarding.json");
    if onboarding_file.exists()
        && verify_path_contained_no_reparse(&install_dir, &onboarding_file).is_ok()
    {
        launch_args.push(format!(
            "--tci-onboarding={}",
            onboarding_file.to_string_lossy()
        ));
    }

    #[cfg(target_os = "windows")]
    if is_process_elevated() {
        return spawn_de_elevated_process(exe_lock.path(), &launch_args, Some(&install_dir));
    }

    let mut cmd = std::process::Command::new(exe_lock.path());
    cmd.current_dir(&install_dir);
    cmd.args(&launch_args);

    cmd.spawn()
        .map_err(|e| format!("Failed to launch application: {}", e))?;

    Ok(())
}

/// Validates that an external URL is strictly `http://` or `https://` without control characters or whitespace.
pub fn validate_external_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http:// and https:// URLs are allowed.".to_string());
    }
    if trimmed.len() > 2048 {
        return Err("External URL exceeds maximum allowed length (2048 bytes).".to_string());
    }
    if trimmed.bytes().any(|b| {
        b < 0x20 || b == 0x7f || b.is_ascii_whitespace() || matches!(b, b'"' | b'\'' | b'<' | b'>' | b'`')
    }) {
        return Err("External URL contains forbidden control or delimiter characters.".to_string());
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = validate_external_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        if is_process_elevated() {
            let windir = std::env::var_os("SystemRoot")
                .or_else(|| std::env::var_os("WINDIR"))
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
            let explorer = windir.join("explorer.exe");
            return spawn_de_elevated_process(&explorer, &[trimmed.to_string()], None);
        }

        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let mut verb: Vec<u16> = "open".encode_utf16().collect();
        verb.push(0);
        let mut target: Vec<u16> = trimmed.encode_utf16().collect();
        target.push(0);

        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res as isize) <= 32 {
            return Err(format!("Failed to open external URL (ShellExecute code {}).", res as isize));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn start_uninstallation(
    mut options: UninstallOptions,
    app_name: Option<String>,
    executable_name: Option<String>,
    on_progress: Channel<UninstallProgress>,
) -> Result<(), String> {
    if options.install_dir.len() > 1024
        || options.install_dir.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Err("INVALID_PATH: Invalid uninstall directory argument.".to_string());
    }
    let manifest = resolve_manifest(app_name.as_deref(), Some(&options.app_id), None);
    options.app_id = manifest.app_id.clone();

    if let Some(ref hooks) = manifest.hooks {
        if let Ok(dir) = crate::uninstaller::resolve_authoritative_uninstall_dir(
            &options,
            &manifest.app_name,
            &manifest.executable_name,
        ) {
            run_declarative_hooks(&hooks.pre_uninstall, &dir)?;
        }
    }

    execute_uninstallation(
        &options,
        &manifest.app_name,
        executable_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&manifest.executable_name),
        |prog| {
            let _ = on_progress.send(prog);
        },
    )
}

#[tauri::command]
pub fn minimize_installer<R: tauri::Runtime>(window: tauri::Window<R>) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn exit_installer<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    if is_install_in_progress() {
        request_cancel();
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    app.exit(0);
}
