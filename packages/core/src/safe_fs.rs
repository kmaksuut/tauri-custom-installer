use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Checks if a path is a symlink / NTFS junction / reparse point so we never follow it into another directory.
pub fn is_reparse_point(path: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if let Ok(meta) = fs::symlink_metadata(path) {
            return (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
        }
        false
    }
    #[cfg(not(target_os = "windows"))]
    {
        fs::symlink_metadata(path)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
    }
}

/// Checks whether `root` or any existing path component between `root` and `target` (inclusive)
/// is a symlink or NTFS junction/reparse point.
pub fn has_reparse_ancestor(root: &Path, target: &Path) -> bool {
    if is_reparse_point(root) {
        return true;
    }

    let mut curr = Some(target);
    while let Some(p) = curr {
        if (p.exists() || fs::symlink_metadata(p).is_ok()) && is_reparse_point(p) {
            return true;
        }
        if p == root {
            break;
        }
        curr = p.parent();
    }
    false
}

#[cfg(target_os = "windows")]
struct OwnedHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn to_wide_null(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);
    wide
}

#[cfg(target_os = "windows")]
fn strip_win32_device_prefix(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        trimmed
    }
}

#[cfg(target_os = "windows")]
fn handle_raw_final_path(handle: &OwnedHandle) -> Result<String, String> {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

    let mut buf = vec![0u16; 1024];
    let len = unsafe { GetFinalPathNameByHandleW(handle.0, buf.as_mut_ptr(), buf.len() as u32, 0) };
    if len == 0 {
        let err = unsafe { GetLastError() };
        return Err(format!(
            "GetFinalPathNameByHandleW failed (Win32 error {})",
            err
        ));
    }
    if len as usize > buf.len() {
        buf.resize(len as usize, 0);
        let len2 =
            unsafe { GetFinalPathNameByHandleW(handle.0, buf.as_mut_ptr(), buf.len() as u32, 0) };
        if len2 == 0 || len2 as usize > buf.len() {
            let err = unsafe { GetLastError() };
            return Err(format!(
                "GetFinalPathNameByHandleW retry failed (Win32 error {})",
                err
            ));
        }
        return Ok(strip_win32_device_prefix(&String::from_utf16_lossy(
            &buf[..len2 as usize],
        )));
    }
    Ok(strip_win32_device_prefix(&String::from_utf16_lossy(
        &buf[..len as usize],
    )))
}

#[cfg(target_os = "windows")]
fn is_transient_av_lock_error(win32_err: u32) -> bool {
    // ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33)
    matches!(win32_err, 5 | 32 | 33)
}

#[cfg(target_os = "windows")]
fn retry_on_av_lock<T, F>(mut op: F) -> Result<T, (u32, String)>
where
    F: FnMut() -> Result<T, (u32, String)>,
{
    const BACKOFF_MS: [u64; 5] = [25, 50, 100, 200, 400];
    let mut attempt = 0usize;
    loop {
        match op() {
            Ok(val) => return Ok(val),
            Err((code, msg)) => {
                if attempt < BACKOFF_MS.len() && is_transient_av_lock_error(code) {
                    std::thread::sleep(std::time::Duration::from_millis(BACKOFF_MS[attempt]));
                    attempt += 1;
                    continue;
                }
                return Err((code, msg));
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn open_no_follow_handle(path: &Path, desired_access: u32) -> Result<OwnedHandle, String> {
    use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };

    let wide = to_wide_null(path);
    retry_on_av_lock(|| {
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                desired_access,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
                std::ptr::null_mut(),
            )
        };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            let err = unsafe { GetLastError() };
            return Err((
                err,
                format!("Failed to open handle for {:?} (Win32 error {})", path, err),
            ));
        }
        Ok(OwnedHandle(handle))
    })
    .map_err(|(_, msg)| msg)
}

#[cfg(target_os = "windows")]
fn handle_file_info(handle: &OwnedHandle) -> Result<(u32, u32), String> {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle.0, &mut info) };
    if ok == 0 {
        let err = unsafe { GetLastError() };
        return Err(format!(
            "GetFileInformationByHandle failed (Win32 error {})",
            err
        ));
    }
    Ok((info.dwFileAttributes, info.nNumberOfLinks))
}

#[cfg(target_os = "windows")]
fn handle_final_path(handle: &OwnedHandle) -> Result<String, String> {
    Ok(handle_raw_final_path(handle)?
        .trim_end_matches('\\')
        .to_lowercase())
}

#[cfg(target_os = "windows")]
fn verify_handle_contained(root_final: &str, target_handle: &OwnedHandle, expect_dir: Option<bool>) -> Result<(), String> {
    const FILE_ATTRIBUTE_REPARSE_POINT_FLAG: u32 = 0x0400;
    const FILE_ATTRIBUTE_DIRECTORY_FLAG: u32 = 0x0010;

    let (attrs, n_links) = handle_file_info(target_handle)?;
    if (attrs & FILE_ATTRIBUTE_REPARSE_POINT_FLAG) != 0 {
        return Err("SECURITY: Target is a reparse point / NTFS junction.".to_string());
    }
    let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY_FLAG) != 0;
    if !is_dir && n_links > 1 {
        return Err(format!(
            "SECURITY: Target file has multiple hardlinks (nNumberOfLinks = {}).",
            n_links
        ));
    }
    if let Some(must_be_dir) = expect_dir {
        if is_dir != must_be_dir {
            return Err(format!(
                "SECURITY: Unexpected target file type (expected directory={}).",
                must_be_dir
            ));
        }
    }

    let target_final = handle_final_path(target_handle)?;
    let contained = target_final == root_final
        || target_final.starts_with(&format!("{}\\", root_final));
    if !contained {
        return Err(format!(
            "SECURITY: Final path '{}' escapes root '{}'.",
            target_final, root_final
        ));
    }
    Ok(())
}

/// Verifies that `root` and `target` contain no symlinks/reparse points in any ancestor
/// and that if `target` exists, its resolved final path stays strictly contained within `root`.
pub fn verify_path_contained_no_reparse(root: &Path, target: &Path) -> Result<(), String> {
    if is_reparse_point(root) {
        return Err(format!(
            "SECURITY: Root directory {:?} is a symlink/reparse point.",
            root
        ));
    }
    if has_reparse_ancestor(root, target) {
        return Err(format!(
            "SECURITY: Path {:?} traverses a symlink or NTFS junction.",
            target
        ));
    }
    if !target.starts_with(root) {
        return Err(format!(
            "SECURITY: Path {:?} is outside root {:?}.",
            target, root
        ));
    }

    #[cfg(target_os = "windows")]
    {
        if root.exists() && (target.exists() || fs::symlink_metadata(target).is_ok()) {
            let root_handle = open_no_follow_handle(root, 0)?;
            let (root_attrs, _) = handle_file_info(&root_handle)?;
            if (root_attrs & 0x0400) != 0 {
                return Err("SECURITY: Root handle is a reparse point.".to_string());
            }
            let root_final = handle_final_path(&root_handle)?;
            let target_handle = open_no_follow_handle(target, 0)?;
            verify_handle_contained(&root_final, &target_handle, None)?;
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        if root.exists() && target.exists() {
            let root_canon = fs::canonicalize(root)
                .map_err(|e| format!("Failed canonicalizing root {:?}: {}", root, e))?;
            let target_canon = fs::canonicalize(target)
                .map_err(|e| format!("Failed canonicalizing target {:?}: {}", target, e))?;
            if !target_canon.starts_with(&root_canon) {
                return Err(format!(
                    "SECURITY: Canonical path {:?} escapes root {:?}.",
                    target_canon, root_canon
                ));
            }
        }
        Ok(())
    }
}

/// Safely deletes a file strictly contained inside `root` without following symlinks/junctions
/// and eliminating TOCTOU races via handle-based `SetFileInformationByHandle(FileDispositionInfo)` on Windows.
pub fn safe_remove_file(root: &Path, target: &Path) -> Result<bool, String> {
    if fs::symlink_metadata(target).is_err() {
        return Ok(false);
    }

    verify_path_contained_no_reparse(root, target)?;

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::GetLastError;
        use windows_sys::Win32::Storage::FileSystem::{
            FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
        };

        const DELETE_ACCESS: u32 = 0x0001_0000;
        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;

        let root_handle = open_no_follow_handle(root, 0)?;
        let root_final = handle_final_path(&root_handle)?;

        let handle = open_no_follow_handle(target, DELETE_ACCESS | FILE_READ_ATTRIBUTES_ACCESS)?;
        verify_handle_contained(&root_final, &handle, Some(false))?;

        let disp = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        retry_on_av_lock(|| {
            let ok = unsafe {
                SetFileInformationByHandle(
                    handle.0,
                    FileDispositionInfo,
                    &disp as *const FILE_DISPOSITION_INFO as *const core::ffi::c_void,
                    std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
                )
            };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                return Err((
                    err,
                    format!("Failed to mark {:?} for safe deletion (Win32 error {})", target, err),
                ));
            }
            Ok(())
        })
        .map_err(|(_, msg)| msg)?;
        Ok(true)
    }

    #[cfg(not(target_os = "windows"))]
    {
        if is_reparse_point(target) {
            return Err(format!("SECURITY: Refusing to delete symlink {:?}", target));
        }
        fs::remove_file(target)
            .map_err(|e| format!("Failed removing file {:?}: {}", target, e))?;
        Ok(true)
    }
}

/// Safely deletes an empty directory strictly contained inside `root` without following junctions/symlinks.
pub fn safe_remove_empty_dir(root: &Path, target: &Path) -> Result<bool, String> {
    if fs::symlink_metadata(target).is_err() {
        return Ok(false);
    }

    verify_path_contained_no_reparse(root, target)?;

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::GetLastError;
        use windows_sys::Win32::Storage::FileSystem::{
            FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
        };

        const DELETE_ACCESS: u32 = 0x0001_0000;
        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;

        let root_handle = open_no_follow_handle(root, 0)?;
        let root_final = handle_final_path(&root_handle)?;

        let handle = open_no_follow_handle(target, DELETE_ACCESS | FILE_READ_ATTRIBUTES_ACCESS)?;
        verify_handle_contained(&root_final, &handle, Some(true))?;

        let disp = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        retry_on_av_lock(|| {
            let ok = unsafe {
                SetFileInformationByHandle(
                    handle.0,
                    FileDispositionInfo,
                    &disp as *const FILE_DISPOSITION_INFO as *const core::ffi::c_void,
                    std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
                )
            };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                return Err((
                    err,
                    format!(
                        "Failed to mark directory {:?} for safe deletion (Win32 error {})",
                        target, err
                    ),
                ));
            }
            Ok(())
        })
        .map_err(|(_, msg)| msg)?;
        Ok(true)
    }

    #[cfg(not(target_os = "windows"))]
    {
        if is_reparse_point(target) {
            return Err(format!("SECURITY: Refusing to delete symlink {:?}", target));
        }
        fs::remove_dir(target)
            .map_err(|e| format!("Failed removing empty directory {:?}: {}", target, e))?;
        Ok(true)
    }
}

/// Safely deletes an empty directory `dir` itself via a reparse-safe handle (`FileDispositionInfo`).
pub fn safe_remove_dir_self(dir: &Path) -> Result<bool, String> {
    if fs::symlink_metadata(dir).is_err() {
        return Ok(false);
    }
    if is_reparse_point(dir) {
        return Err(format!(
            "SECURITY: Refusing to delete reparse point directory {:?}.",
            dir
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::GetLastError;
        use windows_sys::Win32::Storage::FileSystem::{
            FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
        };

        const DELETE_ACCESS: u32 = 0x0001_0000;
        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;

        let handle = open_no_follow_handle(dir, DELETE_ACCESS | FILE_READ_ATTRIBUTES_ACCESS)?;
        let (attrs, _) = handle_file_info(&handle)?;
        if (attrs & 0x0400) != 0 {
            return Err(format!(
                "SECURITY: Refusing to delete reparse point directory {:?}.",
                dir
            ));
        }
        if (attrs & 0x0010) == 0 {
            return Err(format!("SECURITY: Target {:?} is not a directory.", dir));
        }

        let disp = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        retry_on_av_lock(|| {
            let ok = unsafe {
                SetFileInformationByHandle(
                    handle.0,
                    FileDispositionInfo,
                    &disp as *const FILE_DISPOSITION_INFO as *const core::ffi::c_void,
                    std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
                )
            };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                return Err((
                    err,
                    format!(
                        "Failed to mark directory {:?} for safe deletion (Win32 error {})",
                        dir, err
                    ),
                ));
            }
            Ok(())
        })
        .map_err(|(_, msg)| msg)?;
        Ok(true)
    }

    #[cfg(not(target_os = "windows"))]
    {
        fs::remove_dir(dir).map_err(|e| format!("Failed removing directory {:?}: {}", dir, e))?;
        Ok(true)
    }
}

/// Schedules a file or directory for deletion on the next Windows reboot via `MOVEFILE_DELAY_UNTIL_REBOOT`.
pub fn schedule_delete_on_reboot(path: &Path) {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
        let wide = to_wide_null(path);
        unsafe {
            let _ = MoveFileExW(wide.as_ptr(), std::ptr::null(), MOVEFILE_DELAY_UNTIL_REBOOT);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }
}

/// Recursively deletes `dir` and its contents without ever traversing symlinks or NTFS
/// junctions, deleting every regular file and subdirectory through handle-verified primitives.
pub fn safe_remove_dir_tree(root: &Path, dir: &Path) -> Result<(), String> {
    if fs::symlink_metadata(dir).is_err() {
        return Ok(());
    }
    if is_reparse_point(dir) {
        return Err(format!(
            "SECURITY: Refusing to delete reparse point directory {:?}.",
            dir
        ));
    }
    if dir != root {
        verify_path_contained_no_reparse(root, dir)?;
    }

    let entries = fs::read_dir(dir)
        .map_err(|e| format!("Failed reading directory {:?} for cleanup: {}", dir, e))?;
    for entry_res in entries {
        let entry =
            entry_res.map_err(|e| format!("Failed iterating directory {:?}: {}", dir, e))?;
        let entry_path = entry.path();
        if is_reparse_point(&entry_path) {
            return Err(format!(
                "SECURITY: Refusing to clean up reparse point {:?}.",
                entry_path
            ));
        }
        let meta = fs::symlink_metadata(&entry_path)
            .map_err(|e| format!("Failed inspecting {:?}: {}", entry_path, e))?;
        if meta.is_dir() {
            safe_remove_dir_tree(root, &entry_path)?;
        } else {
            let _ = safe_remove_file(root, &entry_path)?;
        }
    }

    if dir == root {
        let _ = safe_remove_dir_self(dir)?;
    } else {
        let _ = safe_remove_empty_dir(root, dir)?;
    }
    Ok(())
}

/// Atomically replaces `target` with `tmp_path` inside `root` via handle-based `FileRenameInfo`
/// (with `MoveFileExW` fallback and bounded AV-lock retry), verifying `target` is neither a
/// reparse point nor a multi-link hardlink before replacing.
pub fn safe_replace_file_from_temp(root: &Path, tmp_path: &Path, target: &Path) -> Result<(), String> {
    if is_reparse_point(root) {
        return Err(format!(
            "SECURITY: Refusing replace inside reparse point directory {:?}.",
            root
        ));
    }
    if has_reparse_ancestor(root, target) || is_reparse_point(target) {
        return Err(format!(
            "SECURITY: Refusing replace of reparse point {:?}.",
            target
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::GetLastError;
        use windows_sys::Win32::Storage::FileSystem::{
            FileRenameInfo, MoveFileExW, SetFileInformationByHandle, FILE_RENAME_INFO,
            MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };

        const DELETE_ACCESS: u32 = 0x0001_0000;
        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;

        let root_handle = open_no_follow_handle(root, 0)?;
        let (root_attrs, _) = handle_file_info(&root_handle)?;
        if (root_attrs & 0x0400) != 0 {
            return Err("SECURITY: Root directory handle is a reparse point.".to_string());
        }
        let root_final = handle_final_path(&root_handle)?;

        if fs::symlink_metadata(target).is_ok() {
            let target_h = open_no_follow_handle(target, FILE_READ_ATTRIBUTES_ACCESS)?;
            verify_handle_contained(&root_final, &target_h, Some(false))?;
        }

        let tmp_handle = open_no_follow_handle(tmp_path, DELETE_ACCESS | FILE_READ_ATTRIBUTES_ACCESS)?;
        verify_handle_contained(&root_final, &tmp_handle, Some(false))?;

        let target_canon = if let Some(p) = target.parent() {
            let p_handle = open_no_follow_handle(p, 0)?;
            let p_final = handle_raw_final_path(&p_handle)?;
            let file_name = target
                .file_name()
                .ok_or_else(|| format!("Invalid target filename {:?}", target))?;
            PathBuf::from(p_final).join(file_name)
        } else {
            target.to_path_buf()
        };

        let target_w: Vec<u16> = target_canon.as_os_str().encode_wide().collect();
        let file_name_bytes = target_w
            .len()
            .checked_mul(2)
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| "Target filename too long for FileRenameInfo.".to_string())?;
        let header_size = core::mem::offset_of!(FILE_RENAME_INFO, FileName);
        let total_bytes = header_size + target_w.len() * 2 + 2;
        let words = total_bytes.div_ceil(std::mem::size_of::<usize>());
        let mut backing = vec![0usize; words];
        let info_ptr = backing.as_mut_ptr() as *mut FILE_RENAME_INFO;
        unsafe {
            (*info_ptr).Anonymous.ReplaceIfExists = 1;
            (*info_ptr).RootDirectory = std::ptr::null_mut();
            (*info_ptr).FileNameLength = file_name_bytes;
            let dst_slice = std::slice::from_raw_parts_mut(
                (*info_ptr).FileName.as_mut_ptr(),
                target_w.len() + 1,
            );
            dst_slice[..target_w.len()].copy_from_slice(&target_w);
            dst_slice[target_w.len()] = 0;
        }

        let rename_res = retry_on_av_lock(|| {
            let ok = unsafe {
                SetFileInformationByHandle(
                    tmp_handle.0,
                    FileRenameInfo,
                    info_ptr as *const core::ffi::c_void,
                    total_bytes as u32,
                )
            };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                return Err((
                    err,
                    format!("FileRenameInfo failed for {:?} (Win32 error {})", target, err),
                ));
            }
            Ok(())
        });

        match rename_res {
            Ok(()) => Ok(()),
            Err((err, msg)) => {
                // ERROR_NOT_SUPPORTED (50) or ERROR_INVALID_PARAMETER (87) fallback to MoveFileExW
                if err == 50 || err == 87 || err == 1 {
                    drop(tmp_handle);
                    let src_w = to_wide_null(tmp_path);
                    let dst_w = to_wide_null(target);
                    retry_on_av_lock(|| {
                        let ok = unsafe {
                            MoveFileExW(
                                src_w.as_ptr(),
                                dst_w.as_ptr(),
                                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
                            )
                        };
                        if ok == 0 {
                            let e2 = unsafe { GetLastError() };
                            return Err((
                                e2,
                                format!("Atomic replace failed for {:?} (Win32 error {})", target, e2),
                            ));
                        }
                        Ok(())
                    })
                    .map_err(|(_, m)| m)
                } else {
                    Err(msg)
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        fs::rename(tmp_path, target)
            .map_err(|e| format!("Atomic rename failed for {:?}: {}", target, e))
    }
}

/// Atomically writes `bytes` to `path` via a sibling temporary file, `sync_all`, and handle-verified atomic replace.
pub fn atomic_write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid target file path {:?}: missing parent.", path))?;
    if is_reparse_point(parent) || is_reparse_point(path) {
        return Err(format!(
            "SECURITY: Refusing atomic write inside/through reparse point {:?}.",
            path
        ));
    }
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create parent directory {:?}: {}", parent, e))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(".{}.tmp.{}.{}", file_name, std::process::id(), nonce));

    {
        #[cfg(target_os = "windows")]
        let mut tmp_file = {
            use std::os::windows::fs::OpenOptionsExt;
            const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&tmp_path)
                .map_err(|e| format!("Failed to create temporary file {:?}: {}", tmp_path, e))?
        };
        #[cfg(not(target_os = "windows"))]
        let mut tmp_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temporary file {:?}: {}", tmp_path, e))?;
        if let Err(e) = tmp_file.write_all(bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed writing temporary file {:?}: {}", tmp_path, e));
        }
        if let Err(e) = tmp_file.sync_all() {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed flushing temporary file {:?}: {}", tmp_path, e));
        }
    }

    if let Err(e) = safe_replace_file_from_temp(parent, &tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }
    Ok(())
}

/// Atomically creates a new directory with a restricted DACL (and fails if it already exists)
/// to prevent directory squatting / temp-dir race LPE attacks.
pub fn create_restricted_directory(path: &Path, admin_only: bool) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if is_reparse_point(parent) {
            return Err(format!(
                "SECURITY: Refusing to create restricted directory inside reparse point {:?}.",
                parent
            ));
        }
    }

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
        use windows_sys::Win32::Security::Authorization::{
            ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
        };
        use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
        use windows_sys::Win32::Storage::FileSystem::CreateDirectoryW;

        // Protected DACL: SYSTEM + Builtin Administrators (plus Creator Owner if un-elevated)
        let sddl = if admin_only {
            "D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)"
        } else {
            "D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)(A;OICI;GA;;;OW)"
        };
        let mut sddl_w: Vec<u16> = sddl.encode_utf16().collect();
        sddl_w.push(0);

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
            let err = unsafe { GetLastError() };
            return Err(format!(
                "Failed building restricted security descriptor (Win32 error {})",
                err
            ));
        }

        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        let wide_path = to_wide_null(path);
        let ok_dir = unsafe { CreateDirectoryW(wide_path.as_ptr(), &sa) };
        unsafe {
            LocalFree(sd as _);
        }
        if ok_dir == 0 {
            let err = unsafe { GetLastError() };
            return Err(format!(
                "Failed creating restricted directory {:?} (Win32 error {})",
                path, err
            ));
        }

        let handle = open_no_follow_handle(path, 0)?;
        let (attrs, _) = handle_file_info(&handle)?;
        if (attrs & 0x0400) != 0 || (attrs & 0x0010) == 0 {
            return Err(format!(
                "SECURITY: Newly created directory {:?} failed handle verification.",
                path
            ));
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = admin_only;
        fs::create_dir(path)
            .map_err(|e| format!("Failed creating restricted directory {:?}: {}", path, e))
    }
}

/// Creates `target` and all missing intermediate directories under `root`, verifying each
/// created or traversed directory handle stays strictly contained within `root` without reparse points.
pub fn safe_create_dir_all(root: &Path, target: &Path) -> Result<Vec<PathBuf>, String> {
    if is_reparse_point(root) {
        return Err(format!(
            "SECURITY: Root directory {:?} is a symlink/reparse point.",
            root
        ));
    }
    if !target.starts_with(root) {
        return Err(format!(
            "SECURITY: Target directory {:?} is outside root {:?}.",
            target, root
        ));
    }
    if target == root {
        return Ok(Vec::new());
    }

    let mut stack = Vec::new();
    let mut curr = target;
    while curr != root && curr.starts_with(root) {
        stack.push(curr.to_path_buf());
        match curr.parent() {
            Some(p) => curr = p,
            None => break,
        }
    }

    #[cfg(target_os = "windows")]
    let root_final = {
        let root_handle = open_no_follow_handle(root, 0)?;
        let (attrs, _) = handle_file_info(&root_handle)?;
        if (attrs & 0x0400) != 0 || (attrs & 0x0010) == 0 {
            return Err(format!("SECURITY: Invalid root directory {:?}.", root));
        }
        handle_final_path(&root_handle)?
    };

    let mut newly_created = Vec::new();
    for dir in stack.into_iter().rev() {
        if fs::symlink_metadata(&dir).is_err() {
            match fs::create_dir(&dir) {
                Ok(()) => newly_created.push(dir.clone()),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => {
                    return Err(format!("Failed creating directory {:?}: {}", dir, e));
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            let h = open_no_follow_handle(&dir, 0)?;
            verify_handle_contained(&root_final, &h, Some(true))?;
        }
        #[cfg(not(target_os = "windows"))]
        {
            verify_path_contained_no_reparse(root, &dir)?;
        }
    }

    Ok(newly_created)
}

/// Opens/creates a regular file strictly inside `root` without following reparse points or
/// overwriting hardlinks (`nNumberOfLinks > 1`), verifying the opened Win32 handle's final path
/// BEFORE returning the `File`. Never uses `CREATE_ALWAYS` on an existing target.
pub fn safe_create_file(root: &Path, target: &Path) -> Result<File, String> {
    if !target.starts_with(root) {
        return Err(format!(
            "SECURITY: File path {:?} is outside root {:?}.",
            target, root
        ));
    }
    if has_reparse_ancestor(root, target) {
        return Err(format!(
            "SECURITY: Refusing to create file through reparse point {:?}.",
            target
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::io::{FromRawHandle, RawHandle};
        use windows_sys::Win32::Foundation::{GetLastError, GENERIC_WRITE, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FileDispositionInfo, SetFileInformationByHandle, CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_SHARE_READ,
        };

        const DELETE_ACCESS: u32 = 0x0001_0000;
        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;
        const ERROR_FILE_EXISTS: u32 = 80;
        const ERROR_ALREADY_EXISTS: u32 = 183;

        let root_handle = open_no_follow_handle(root, 0)?;
        let root_final = handle_final_path(&root_handle)?;
        let wide = to_wide_null(target);

        let raw_handle = retry_on_av_lock(|| {
            let h = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_WRITE | FILE_READ_ATTRIBUTES_ACCESS | DELETE_ACCESS,
                    FILE_SHARE_READ,
                    std::ptr::null(),
                    CREATE_NEW,
                    FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                    std::ptr::null_mut(),
                )
            };
            if !h.is_null() && h != INVALID_HANDLE_VALUE {
                return Ok(h);
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_FILE_EXISTS || err == ERROR_ALREADY_EXISTS {
                let existing = open_no_follow_handle(target, DELETE_ACCESS | FILE_READ_ATTRIBUTES_ACCESS)
                    .map_err(|msg| (err, msg))?;
                verify_handle_contained(&root_final, &existing, Some(false))
                    .map_err(|msg| (0u32, msg))?;

                let disp = FILE_DISPOSITION_INFO { DeleteFile: 1 };
                let ok_del = unsafe {
                    SetFileInformationByHandle(
                        existing.0,
                        FileDispositionInfo,
                        &disp as *const FILE_DISPOSITION_INFO as *const core::ffi::c_void,
                        std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
                    )
                };
                if ok_del == 0 {
                    let del_err = unsafe { GetLastError() };
                    return Err((
                        del_err,
                        format!(
                            "Failed replacing existing file {:?} safely (Win32 error {})",
                            target, del_err
                        ),
                    ));
                }
                drop(existing);

                let h2 = unsafe {
                    CreateFileW(
                        wide.as_ptr(),
                        GENERIC_WRITE | FILE_READ_ATTRIBUTES_ACCESS | DELETE_ACCESS,
                        FILE_SHARE_READ,
                        std::ptr::null(),
                        CREATE_NEW,
                        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                        std::ptr::null_mut(),
                    )
                };
                if !h2.is_null() && h2 != INVALID_HANDLE_VALUE {
                    return Ok(h2);
                }
                let err2 = unsafe { GetLastError() };
                return Err((
                    err2,
                    format!("Failed to safely create file {:?} (Win32 error {})", target, err2),
                ));
            }
            Err((
                err,
                format!("Failed to safely create file {:?} (Win32 error {})", target, err),
            ))
        })
        .map_err(|(_, msg)| msg)?;

        let owned = OwnedHandle(raw_handle);
        if let Err(err) = verify_handle_contained(&root_final, &owned, Some(false)) {
            let disp = FILE_DISPOSITION_INFO { DeleteFile: 1 };
            unsafe {
                let _ = SetFileInformationByHandle(
                    owned.0,
                    FileDispositionInfo,
                    &disp as *const FILE_DISPOSITION_INFO as *const core::ffi::c_void,
                    std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
                );
            }
            return Err(err);
        }

        let raw_ptr = owned.0 as RawHandle;
        std::mem::forget(owned);
        Ok(unsafe { File::from_raw_handle(raw_ptr) })
    }

    #[cfg(not(target_os = "windows"))]
    {
        verify_path_contained_no_reparse(root, target)?;
        File::create(target).map_err(|e| format!("Failed creating file {:?}: {}", target, e))
    }
}

/// Opens an existing regular file for reading strictly inside `root`, verifying the opened
/// Win32 handle's final path and denying concurrent write/delete sharing.
pub fn safe_open_read(root: &Path, target: &Path) -> Result<File, String> {
    if !target.starts_with(root) {
        return Err(format!(
            "SECURITY: File path {:?} is outside root {:?}.",
            target, root
        ));
    }
    if has_reparse_ancestor(root, target) {
        return Err(format!(
            "SECURITY: Refusing to open file through reparse point {:?}.",
            target
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::io::{FromRawHandle, RawHandle};
        use windows_sys::Win32::Foundation::{GetLastError, GENERIC_READ, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, OPEN_EXISTING,
        };

        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;

        let root_handle = open_no_follow_handle(root, 0)?;
        let root_final = handle_final_path(&root_handle)?;

        let wide = to_wide_null(target);
        let raw_handle = retry_on_av_lock(|| {
            let h = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_READ | FILE_READ_ATTRIBUTES_ACCESS,
                    FILE_SHARE_READ,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OPEN_REPARSE_POINT,
                    std::ptr::null_mut(),
                )
            };
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                let err = unsafe { GetLastError() };
                return Err((
                    err,
                    format!("Failed to safely open file {:?} (Win32 error {})", target, err),
                ));
            }
            Ok(h)
        })
        .map_err(|(_, msg)| msg)?;
        let owned = OwnedHandle(raw_handle);
        verify_handle_contained(&root_final, &owned, Some(false))?;

        let raw_ptr = owned.0 as RawHandle;
        std::mem::forget(owned);
        Ok(unsafe { File::from_raw_handle(raw_ptr) })
    }

    #[cfg(not(target_os = "windows"))]
    {
        verify_path_contained_no_reparse(root, target)?;
        File::open(target).map_err(|e| format!("Failed opening file {:?}: {}", target, e))
    }
}

/// Holds a read-only (`FILE_SHARE_READ` without write/delete share) verified handle to an
/// executable file inside `root` so it cannot be modified or replaced between verification and `CreateProcessW`.
pub struct VerifiedExecutableLock {
    verified_path: PathBuf,
    #[cfg(target_os = "windows")]
    _handle: OwnedHandle,
}

impl VerifiedExecutableLock {
    pub fn path(&self) -> &Path {
        &self.verified_path
    }
}

/// Verifies `exe` is a non-reparse regular file contained inside `root` and holds an exclusive
/// read-share lock (`FILE_SHARE_READ` only) until the returned `VerifiedExecutableLock` is dropped.
pub fn lock_verified_executable(root: &Path, exe: &Path) -> Result<VerifiedExecutableLock, String> {
    if !exe.starts_with(root) {
        return Err(format!(
            "SECURITY: Executable path {:?} is outside root {:?}.",
            exe, root
        ));
    }
    if has_reparse_ancestor(root, exe) {
        return Err(format!(
            "SECURITY: Refusing to execute file through reparse point {:?}.",
            exe
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{GetLastError, GENERIC_READ, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, OPEN_EXISTING,
        };

        const FILE_READ_ATTRIBUTES_ACCESS: u32 = 0x0000_0080;

        let root_handle = open_no_follow_handle(root, 0)?;
        let root_final = handle_final_path(&root_handle)?;

        let wide = to_wide_null(exe);
        let raw_handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_READ | FILE_READ_ATTRIBUTES_ACCESS,
                FILE_SHARE_READ,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if raw_handle.is_null() || raw_handle == INVALID_HANDLE_VALUE {
            let err = unsafe { GetLastError() };
            return Err(format!(
                "Failed to lock verified executable {:?} (Win32 error {})",
                exe, err
            ));
        }
        let owned = OwnedHandle(raw_handle);
        verify_handle_contained(&root_final, &owned, Some(false))?;
        let final_path = handle_raw_final_path(&owned)?;

        Ok(VerifiedExecutableLock {
            verified_path: PathBuf::from(final_path),
            _handle: owned,
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        verify_path_contained_no_reparse(root, exe)?;
        let canon = fs::canonicalize(exe)
            .map_err(|e| format!("Failed canonicalizing executable {:?}: {}", exe, e))?;
        Ok(VerifiedExecutableLock {
            verified_path: canon,
        })
    }
}
