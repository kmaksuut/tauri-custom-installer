use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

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
fn normalize_win32_final_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    let without_prefix = if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        trimmed
    };
    without_prefix.trim_end_matches('\\').to_lowercase()
}

#[cfg(target_os = "windows")]
fn open_no_follow_handle(path: &Path, desired_access: u32) -> Result<OwnedHandle, String> {
    use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };

    let wide = to_wide_null(path);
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
        return Err(format!(
            "Failed to open handle for {:?} (Win32 error {})",
            path, err
        ));
    }
    Ok(OwnedHandle(handle))
}

#[cfg(target_os = "windows")]
fn handle_file_attributes(handle: &OwnedHandle) -> Result<u32, String> {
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
    Ok(info.dwFileAttributes)
}

#[cfg(target_os = "windows")]
fn handle_final_path(handle: &OwnedHandle) -> Result<String, String> {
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
        return Ok(normalize_win32_final_path(&String::from_utf16_lossy(
            &buf[..len2 as usize],
        )));
    }
    Ok(normalize_win32_final_path(&String::from_utf16_lossy(
        &buf[..len as usize],
    )))
}

#[cfg(target_os = "windows")]
fn verify_handle_contained(root_final: &str, target_handle: &OwnedHandle, expect_dir: Option<bool>) -> Result<(), String> {
    const FILE_ATTRIBUTE_REPARSE_POINT_FLAG: u32 = 0x0400;
    const FILE_ATTRIBUTE_DIRECTORY_FLAG: u32 = 0x0010;

    let attrs = handle_file_attributes(target_handle)?;
    if (attrs & FILE_ATTRIBUTE_REPARSE_POINT_FLAG) != 0 {
        return Err("SECURITY: Target is a reparse point / NTFS junction.".to_string());
    }
    if let Some(must_be_dir) = expect_dir {
        let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY_FLAG) != 0;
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
            let root_attrs = handle_file_attributes(&root_handle)?;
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
            return Err(format!(
                "Failed to mark {:?} for safe deletion (Win32 error {})",
                target, err
            ));
        }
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
            return Err(format!(
                "Failed to mark directory {:?} for safe deletion (Win32 error {})",
                target, err
            ));
        }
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

/// Atomically writes `bytes` to `path` via a sibling temporary file, `sync_all`, and atomic replace.
pub fn atomic_write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid target file path {:?}: missing parent.", path))?;
    if is_reparse_point(parent) {
        return Err(format!(
            "SECURITY: Refusing atomic write inside reparse point directory {:?}.",
            parent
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
        let mut tmp_file = File::create(&tmp_path)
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

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::GetLastError;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };

        let src_w = to_wide_null(&tmp_path);
        let dst_w = to_wide_null(path);
        let ok = unsafe {
            MoveFileExW(
                src_w.as_ptr(),
                dst_w.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            let err = unsafe { GetLastError() };
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "Atomic replace failed for {:?} (Win32 error {})",
                path, err
            ));
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Err(e) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Atomic rename failed for {:?}: {}", path, e));
        }
        Ok(())
    }
}
