use std::path::Path;
use crate::models::RunningProcessInfo;

#[cfg(target_os = "windows")]
fn normalize_win_path_for_scope(p: &Path) -> Option<String> {
    if !p.exists() {
        return None;
    }
    let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = resolved.to_string_lossy().replace('/', "\\");
    let stripped = if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s
    };
    Some(stripped.trim_end_matches('\\').to_lowercase())
}

/// Checks for running processes matching `executable_name` and optionally scoped to `install_dir`.
/// Fail-closed when `install_dir` is provided:
/// - If `install_dir` does not exist, returns `is_running = false` (never falls back to unscoped basename match).
/// - If `OpenProcess` or `QueryFullProcessImageNameW` fails, the process is NOT treated as a match.
pub fn check_running_process(executable_name: &str) -> RunningProcessInfo {
    check_running_process_in_dir(executable_name, None)
}

pub fn check_running_process_in_dir(
    executable_name: &str,
    install_dir: Option<&Path>,
) -> RunningProcessInfo {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        };

        let target_base = executable_name
            .trim_end_matches(".exe")
            .to_lowercase();
        let target_with_ext = format!("{}.exe", target_base);
        let current_pid = std::process::id();

        let normalized_dir = match install_dir {
            Some(d) => match normalize_win_path_for_scope(d) {
                Some(norm) => Some(norm),
                None => {
                    // Fail-closed: requested install_dir does not exist
                    return RunningProcessInfo {
                        is_running: false,
                        process_ids: Vec::new(),
                        process_names: Vec::new(),
                    };
                }
            },
            None => None,
        };

        let mut pids = Vec::new();
        let mut names = Vec::new();

        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
                return RunningProcessInfo {
                    is_running: false,
                    process_ids: Vec::new(),
                    process_names: Vec::new(),
                };
            }

            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    if pid != 0 && pid != current_pid {
                        let name_len = entry
                            .szExeFile
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(entry.szExeFile.len());
                        let exe_name = String::from_utf16_lossy(&entry.szExeFile[..name_len]);
                        let exe_lower = exe_name.to_lowercase();

                        if exe_lower == target_with_ext || exe_lower == target_base {
                            let matches_scope = if let Some(ref dir_prefix) = normalized_dir {
                                let mut matched = false;
                                let h_proc =
                                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                                if !h_proc.is_null() {
                                    let mut img_buf = [0u16; 1024];
                                    let mut img_len = img_buf.len() as u32;
                                    if QueryFullProcessImageNameW(
                                        h_proc,
                                        0,
                                        img_buf.as_mut_ptr(),
                                        &mut img_len,
                                    ) != 0
                                    {
                                        let raw_path = String::from_utf16_lossy(
                                            &img_buf[..img_len as usize],
                                        )
                                        .replace('/', "\\");
                                        let full_path = raw_path
                                            .strip_prefix(r"\\?\")
                                            .unwrap_or(&raw_path)
                                            .to_lowercase();
                                        matched = full_path
                                            .starts_with(&format!("{}\\", dir_prefix));
                                    }
                                    CloseHandle(h_proc);
                                }
                                matched
                            } else {
                                true
                            };

                            if matches_scope {
                                pids.push(pid);
                                names.push(exe_name);
                            }
                        }
                    }

                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }

            CloseHandle(snapshot);
        }

        RunningProcessInfo {
            is_running: !pids.is_empty(),
            process_ids: pids,
            process_names: names,
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = executable_name;
        let _ = install_dir;
        RunningProcessInfo {
            is_running: false,
            process_ids: Vec::new(),
            process_names: Vec::new(),
        }
    }
}

#[cfg(target_os = "windows")]
fn query_process_image_and_creation_time(
    h_proc: windows_sys::Win32::Foundation::HANDLE,
) -> Option<(String, (u32, u32))> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, QueryFullProcessImageNameW};

    let mut img_buf = [0u16; 1024];
    let mut img_len = img_buf.len() as u32;
    let ok_name = unsafe {
        QueryFullProcessImageNameW(h_proc, 0, img_buf.as_mut_ptr(), &mut img_len)
    };
    if ok_name == 0 {
        return None;
    }
    let raw_path = String::from_utf16_lossy(&img_buf[..img_len as usize]).replace('/', "\\");
    let full_path = raw_path
        .strip_prefix(r"\\?\")
        .unwrap_or(&raw_path)
        .to_lowercase();

    let mut creation: FILETIME = unsafe { std::mem::zeroed() };
    let mut exit: FILETIME = unsafe { std::mem::zeroed() };
    let mut kernel: FILETIME = unsafe { std::mem::zeroed() };
    let mut user: FILETIME = unsafe { std::mem::zeroed() };
    let ok_times = unsafe { GetProcessTimes(h_proc, &mut creation, &mut exit, &mut kernel, &mut user) };
    if ok_times == 0 {
        return None;
    }

    Some((full_path, (creation.dwLowDateTime, creation.dwHighDateTime)))
}

#[cfg(target_os = "windows")]
struct VerifiedProcessHandle {
    pid: u32,
    creation_time: (u32, u32),
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(target_os = "windows")]
impl Drop for VerifiedProcessHandle {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.handle);
            }
        }
    }
}

/// Closes ONLY processes verified to originate from inside `install_dir`.
/// Retains verified process handles + creation times across `WM_CLOSE` -> `TerminateProcess`
/// so Windows PID reuse cannot terminate an unrelated process (`TCI-05`).
pub fn close_running_app_processes_strict(
    executable_name: &str,
    install_dir: &Path,
) -> Result<(), String> {
    if !install_dir.exists() {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, INVALID_HANDLE_VALUE, LPARAM};
        use windows_sys::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowThreadProcessId, PostMessageW, WM_CLOSE,
        };

        const WAIT_TIMEOUT_CODE: u32 = 0x0000_0102;

        let Some(dir_prefix) = normalize_win_path_for_scope(install_dir) else {
            return Ok(());
        };
        let target_base = executable_name.trim_end_matches(".exe").to_lowercase();
        let target_with_ext = format!("{}.exe", target_base);
        let current_pid = std::process::id();

        let mut verified_handles: Vec<VerifiedProcessHandle> = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
                return Ok(());
            }

            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    if pid != 0 && pid != current_pid {
                        let name_len = entry
                            .szExeFile
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(entry.szExeFile.len());
                        let exe_name = String::from_utf16_lossy(&entry.szExeFile[..name_len]);
                        let exe_lower = exe_name.to_lowercase();
                        if exe_lower == target_with_ext || exe_lower == target_base {
                            let h_proc = OpenProcess(
                                PROCESS_QUERY_LIMITED_INFORMATION
                                    | PROCESS_TERMINATE
                                    | PROCESS_SYNCHRONIZE,
                                0,
                                pid,
                            );
                            if !h_proc.is_null() {
                                if let Some((full_path, ctime)) =
                                    query_process_image_and_creation_time(h_proc)
                                {
                                    if full_path.starts_with(&format!("{}\\", dir_prefix)) {
                                        verified_handles.push(VerifiedProcessHandle {
                                            pid,
                                            creation_time: ctime,
                                            handle: h_proc,
                                        });
                                        // Ownership transferred into `verified_handles`
                                        if Process32NextW(snapshot, &mut entry) == 0 {
                                            break;
                                        }
                                        continue;
                                    }
                                }
                                CloseHandle(h_proc);
                            }
                        }
                    }
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }

        if verified_handles.is_empty() {
            return Ok(());
        }

        unsafe extern "system" fn close_windows_for_pid(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let target_pid = lparam as u32;
            let mut win_pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut win_pid);
            if win_pid == target_pid {
                let _ = PostMessageW(hwnd, WM_CLOSE, 0, 0);
            }
            1
        }

        for proc in &verified_handles {
            unsafe {
                let _ = EnumWindows(Some(close_windows_for_pid), proc.pid as isize);
            }
        }

        std::thread::sleep(std::time::Duration::from_millis(400));

        for proc in &verified_handles {
            unsafe {
                if WaitForSingleObject(proc.handle, 0) == WAIT_TIMEOUT_CODE {
                    // Re-verify identity (image path + creation time) on the retained handle before TerminateProcess
                    if let Some((full_path, ctime)) =
                        query_process_image_and_creation_time(proc.handle)
                    {
                        if ctime == proc.creation_time
                            && full_path.starts_with(&format!("{}\\", dir_prefix))
                        {
                            let _ = TerminateProcess(proc.handle, 1);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (executable_name, install_dir);
        Ok(())
    }
}

/// Closes processes matching `executable_name`; if `install_dir` is `None`, refuses to kill blindly.
pub fn close_running_app_processes(
    executable_name: &str,
    install_dir: Option<&Path>,
) -> Result<(), String> {
    let Some(dir) = install_dir else {
        return Err(
            "UNVERIFIED_TARGET: Refusing to terminate processes without an explicit install directory."
                .to_string(),
        );
    };
    close_running_app_processes_strict(executable_name, dir)
}

pub fn kill_processes(pids: &[u32]) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, TerminateProcess, PROCESS_TERMINATE,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowThreadProcessId, PostMessageW, WM_CLOSE,
        };

        let current_pid = std::process::id();

        unsafe extern "system" fn close_windows_for_pid(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let target_pid = lparam as u32;
            let mut win_pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut win_pid);
            if win_pid == target_pid {
                let _ = PostMessageW(hwnd, WM_CLOSE, 0, 0);
            }
            1
        }

        unsafe {
            // 1. Graceful WM_CLOSE broadcast to matching PIDs
            for &pid in pids {
                if pid == 0 || pid == current_pid {
                    continue;
                }
                let _ = EnumWindows(Some(close_windows_for_pid), pid as isize);
            }

            std::thread::sleep(std::time::Duration::from_millis(400));

            // 2. Terminate any remaining processes
            for &pid in pids {
                if pid == 0 || pid == current_pid {
                    continue;
                }
                let h_proc = OpenProcess(PROCESS_TERMINATE, 0, pid);
                if !h_proc.is_null() {
                    let _ = TerminateProcess(h_proc, 1);
                    CloseHandle(h_proc);
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = pids;
    }

    Ok(())
}
