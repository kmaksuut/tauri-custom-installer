use std::collections::HashSet;
use std::fs;
use std::io::{self, Cursor, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;
use sha2::{Digest, Sha256};
use zip::ZipArchive;
use crate::footer::{
    read_appended_manifest, read_footer_from_current_exe, verify_section_sha256, SectionReader,
};
use crate::models::{AppManifest, InstallManifest, InstallProgress, InstalledFileEntry};
use crate::safe_fs::{
    atomic_write_file, is_reparse_point, safe_create_dir_all, safe_create_file, safe_open_read,
    safe_remove_dir_self, safe_remove_dir_tree, safe_remove_empty_dir, safe_remove_file,
    verify_path_contained_no_reparse,
};

static EMBEDDED_PAYLOAD: OnceLock<&'static [u8]> = OnceLock::new();
static EMBEDDED_MANIFEST_JSON: OnceLock<&'static str> = OnceLock::new();
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

const ZSTD_MAGIC: [u8; 4] = [0x28, 0xB5, 0x2F, 0xFD];
const MAX_SINGLE_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GB per file
const MAX_TOTAL_EXTRACTED_BYTES: u64 = 16 * 1024 * 1024 * 1024; // 16 GB total extracted payload
const MAX_FILE_COUNT: usize = 50_000;
const MAX_ENTRY_PATH_LEN: usize = 1024;
pub const MAX_COMPRESSION_RATIO: u64 = 1000;
pub const RATIO_CHECK_MIN_BYTES: u64 = 1024 * 1024; // 1 MB threshold before ratio check

#[inline]
pub fn check_compression_ratio(
    compressed_bytes: u64,
    uncompressed_bytes: u64,
) -> Result<(), String> {
    if uncompressed_bytes >= RATIO_CHECK_MIN_BYTES {
        let too_high = uncompressed_bytes
            .checked_div(compressed_bytes)
            .is_none_or(|ratio| ratio > MAX_COMPRESSION_RATIO);
        if too_high {
            return Err(
                "SECURITY: Archive entry exceeds maximum safe compression ratio (potential archive bomb)."
                    .to_string(),
            );
        }
    }
    Ok(())
}

/// Summary returned by transaction / staged rollback operations so partial rollback failures
/// are explicitly surfaced instead of silently discarded.
#[derive(Debug, Clone, Default)]
pub struct RollbackReport {
    pub failures: Vec<String>,
}

impl RollbackReport {
    pub fn is_clean(&self) -> bool {
        self.failures.is_empty()
    }

    pub fn summary(&self) -> String {
        if self.failures.is_empty() {
            String::new()
        } else {
            self.failures.join("; ")
        }
    }
}

#[inline]
pub fn check_extraction_limits(
    file_size: u64,
    total_extracted: u64,
    file_count: usize,
) -> Result<(), String> {
    if file_count > MAX_FILE_COUNT {
        return Err("Archive exceeds maximum safe file count limit (50,000 files).".to_string());
    }
    if file_size > MAX_SINGLE_FILE_BYTES {
        return Err("Archive entry exceeds maximum safe single-file size limit (4 GB).".to_string());
    }
    if total_extracted > MAX_TOTAL_EXTRACTED_BYTES {
        return Err("Archive exceeds maximum safe uncompressed size limit (16 GB).".to_string());
    }
    Ok(())
}

/// Returns whether development manifest/payload fallbacks are compiled in (`debug_assertions`).
pub fn is_dev_fallback_enabled() -> bool {
    cfg!(debug_assertions)
}

#[derive(Debug, Clone)]
pub struct ExtractionReport {
    pub bytes_extracted: u64,
    pub files: Vec<InstalledFileEntry>,
    pub directories: Vec<String>,
}

/// Holds a staged extraction transaction; rolls back automatically on drop unless `commit()` is called.
pub struct StagedExtraction {
    pub report: ExtractionReport,
    target_dir: PathBuf,
    backup_dir: PathBuf,
    dir_existed_before: bool,
    created_files: Vec<PathBuf>,
    created_dirs: Vec<PathBuf>,
    backed_up_files: Vec<(PathBuf, PathBuf)>,
    committed: bool,
}

impl StagedExtraction {
    pub fn commit(mut self) {
        let _ = safe_remove_dir_tree(&self.target_dir, &self.backup_dir);
        self.committed = true;
    }

    pub fn rollback(mut self) -> RollbackReport {
        let report = self.rollback_inner();
        self.committed = true;
        report
    }

    fn rollback_inner(&mut self) -> RollbackReport {
        let mut report = RollbackReport::default();

        for f in self.created_files.iter().rev() {
            if let Err(e) = safe_remove_file(&self.target_dir, f) {
                report
                    .failures
                    .push(format!("Failed removing created file {:?}: {}", f, e));
            }
        }

        for (backup_path, original_path) in self.backed_up_files.iter().rev() {
            if fs::symlink_metadata(backup_path).is_ok() {
                if let Err(e) = verify_path_contained_no_reparse(&self.target_dir, original_path)
                    .and_then(|_| verify_path_contained_no_reparse(&self.target_dir, backup_path))
                {
                    report.failures.push(format!(
                        "Unsafe backup/restore path ({:?} -> {:?}): {}",
                        backup_path, original_path, e
                    ));
                    continue;
                }
                if let Some(p) = original_path.parent() {
                    if p != self.target_dir {
                        if let Err(e) = safe_create_dir_all(&self.target_dir, p) {
                            report.failures.push(format!(
                                "Failed preparing parent dir {:?} during restore: {}",
                                p, e
                            ));
                            continue;
                        }
                    }
                }
                let restore_res = (|| -> Result<(), String> {
                    let mut src = safe_open_read(&self.target_dir, backup_path)?;
                    let mut dst = safe_create_file(&self.target_dir, original_path)?;
                    io::copy(&mut src, &mut dst).map_err(|e| {
                        format!("Failed copying backup {:?} -> {:?}: {}", backup_path, original_path, e)
                    })?;
                    dst.sync_all().map_err(|e| {
                        format!("Failed flushing restored file {:?}: {}", original_path, e)
                    })?;
                    drop(src);
                    let _ = safe_remove_file(&self.target_dir, backup_path)?;
                    Ok(())
                })();
                if let Err(e) = restore_res {
                    report.failures.push(e);
                }
            }
        }

        if let Err(e) = safe_remove_dir_tree(&self.target_dir, &self.backup_dir) {
            report
                .failures
                .push(format!("Failed removing backup directory {:?}: {}", self.backup_dir, e));
        }
        for d in self.created_dirs.iter().rev() {
            if fs::symlink_metadata(d).is_ok() {
                if let Err(e) = safe_remove_empty_dir(&self.target_dir, d) {
                    if d.exists() {
                        report
                            .failures
                            .push(format!("Failed removing created directory {:?}: {}", d, e));
                    }
                }
            }
        }
        if !self.dir_existed_before && self.target_dir.exists() && !is_reparse_point(&self.target_dir)
        {
            let _ = safe_remove_dir_self(&self.target_dir);
        }

        report
    }
}

impl Drop for StagedExtraction {
    fn drop(&mut self) {
        if !self.committed {
            let _ = self.rollback_inner();
        }
    }
}

/// Registers static embedded payload bytes (legacy/ejected build mode)
pub fn set_embedded_payload(bytes: &'static [u8]) {
    let _ = EMBEDDED_PAYLOAD.set(bytes);
}

/// Registers static embedded manifest JSON (ejected build mode)
pub fn set_embedded_manifest(json: &'static str) {
    let _ = EMBEDDED_MANIFEST_JSON.set(json);
}

/// Resolves the authoritative `AppManifest` from:
/// 1. Appended verified SFX footer in the current executable
/// 2. `.tci\manifest.json` beside `uninstall.exe` (ONLY when unpinned / dev mode and running in uninstall mode)
/// 3. Embedded manifest registered via `set_embedded_manifest`
/// 4. (`debug_assertions` only) `TCI_MANIFEST_PATH` or cwd `tci.manifest.json` / `installer.config.json`
pub fn get_authoritative_manifest() -> Option<AppManifest> {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(m) = read_appended_manifest(&exe_path) {
            return Some(m);
        }
        if !crate::footer::require_pinned_v3() && crate::commands::detect_uninstall_mode() {
            if let Some(parent) = exe_path.parent() {
                let tci_manifest = parent.join(".tci").join("manifest.json");
                if verify_path_contained_no_reparse(parent, &tci_manifest).is_ok() {
                    if let Ok(bytes) = fs::read(&tci_manifest) {
                        if let Ok(im) = serde_json::from_slice::<InstallManifest>(&bytes) {
                            return Some(AppManifest {
                                app_name: im.app_name,
                                app_id: im.app_id,
                                version: im.version,
                                publisher: im.publisher,
                                executable_name: im.executable_name,
                                install_mode: im.install_scope,
                                default_install_dir: Some(im.install_dir),
                                create_desktop_shortcut: im.create_desktop_shortcut,
                                create_start_menu_shortcut: im.create_start_menu_shortcut,
                                window_frame: im.window_frame,
                                ..Default::default()
                            });
                        }
                    }
                }
            }
        }
    }

    if let Some(raw) = EMBEDDED_MANIFEST_JSON.get() {
        if let Ok(m) = serde_json::from_str::<AppManifest>(raw) {
            return Some(m);
        }
    }

    #[cfg(debug_assertions)]
    {
        if let Ok(path) = std::env::var("TCI_MANIFEST_PATH") {
            if let Ok(bytes) = fs::read(&path) {
                if let Ok(m) = serde_json::from_slice::<AppManifest>(&bytes) {
                    return Some(m);
                }
            }
        }

        for candidate in [
            "tci.manifest.json",
            "installer.config.json",
            "../installer.config.json",
        ] {
            if let Ok(bytes) = fs::read(candidate) {
                if let Ok(m) = serde_json::from_slice::<AppManifest>(&bytes) {
                    return Some(m);
                }
            }
        }
    }

    None
}

pub fn request_cancel() {
    CANCEL_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn reset_cancel() {
    CANCEL_REQUESTED.store(false, Ordering::SeqCst);
}

pub fn is_cancelled() -> bool {
    CANCEL_REQUESTED.load(Ordering::SeqCst)
}

/// Validates and normalizes a relative path inside an archive.
/// Rejects `..`, root paths, drive letters, NTFS Alternate Data Streams (`:`),
/// over-long paths, internal rollback directories (`.tci-backup`, `.tci-tx-backup`),
/// ownership/metadata paths under `.tci/` (allowing only staged `.tci/certs/<file>`),
/// and reserved Windows device names (`CON`, `NUL`, `COM1`, etc.).
pub fn sanitize_archive_entry_path(raw: &str) -> Option<PathBuf> {
    if raw.len() > MAX_ENTRY_PATH_LEN {
        return None;
    }
    let normalized = raw.replace('\\', "/");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(':')
        || normalized.contains('\0')
    {
        return None;
    }

    let path = Path::new(&normalized);
    let mut clean = PathBuf::new();
    let mut segments_lower: Vec<String> = Vec::new();

    for comp in path.components() {
        match comp {
            Component::Normal(os_str) => {
                let seg = os_str.to_string_lossy();
                if seg.is_empty()
                    || seg == "."
                    || seg == ".."
                    || seg.contains(':')
                    || seg.ends_with('.')
                    || seg.ends_with(' ')
                    || seg.bytes().any(|b| b < 0x20 || b == 0x7f)
                {
                    return None;
                }
                let seg_lower = seg.trim().to_ascii_lowercase();
                if seg_lower == ".tci-backup" || seg_lower == ".tci-tx-backup" {
                    return None;
                }
                let stem = seg
                    .split('.')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_uppercase();
                if matches!(
                    stem.as_str(),
                    "CON"
                        | "CONIN$"
                        | "CONOUT$"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                ) {
                    return None;
                }
                segments_lower.push(seg_lower);
                clean.push(os_str);
            }
            Component::CurDir => continue,
            _ => return None,
        }
    }

    if segments_lower.is_empty() {
        return None;
    }

    // Protect `.tci` ownership & metadata directory (`.tci/manifest.json`, `.tci/onboarding.json`);
    // only staged X.509 certificate files `.tci/certs/<filename>` are permitted.
    if segments_lower[0] == ".tci"
        && !(segments_lower.len() == 3 && segments_lower[1] == "certs")
    {
        return None;
    }

    Some(clean)
}

/// Backward-compatible wrapper around `extract_payload_detailed` returning total extracted bytes.
pub fn extract_payload<R: Read + Seek, F>(
    reader: R,
    target_dir: &Path,
    on_progress: F,
) -> Result<u64, String>
where
    F: FnMut(InstallProgress),
{
    let report = extract_payload_detailed(reader, target_dir, None, on_progress)?;
    Ok(report.bytes_extracted)
}

/// Extracts either a `.tar.zst` or `.zip` payload stream into `target_dir` and commits immediately.
pub fn extract_payload_detailed<R: Read + Seek, F>(
    reader: R,
    target_dir: &Path,
    expected_uncompressed_bytes: Option<u64>,
    on_progress: F,
) -> Result<ExtractionReport, String>
where
    F: FnMut(InstallProgress),
{
    let staged = extract_payload_staged(reader, target_dir, expected_uncompressed_bytes, on_progress)?;
    let report = staged.report.clone();
    staged.commit();
    Ok(report)
}

/// Extracts payload into `target_dir` inside a `StagedExtraction` transaction that can be
/// rolled back if post-extraction manifest/registry/certificate/hook steps fail.
pub fn extract_payload_staged<R: Read + Seek, F>(
    mut reader: R,
    target_dir: &Path,
    expected_uncompressed_bytes: Option<u64>,
    mut on_progress: F,
) -> Result<StagedExtraction, String>
where
    F: FnMut(InstallProgress),
{
    reset_cancel();

    if target_dir.exists() && is_reparse_point(target_dir) {
        return Err(
            "SECURITY: Refusing to extract into a symlink or NTFS junction directory.".to_string(),
        );
    }

    // Detect archive magic (zstd vs zip)
    let mut magic = [0u8; 4];
    let n_magic = reader
        .read(&mut magic)
        .map_err(|e| format!("Failed reading payload header: {}", e))?;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("Failed seeking payload start: {}", e))?;

    if n_magic < 4 {
        return Err("Payload archive is empty or truncated.".to_string());
    }

    let dir_existed_before = target_dir.exists();
    fs::create_dir_all(target_dir)
        .map_err(|e| format!("Failed to create destination directory {:?}: {}", target_dir, e))?;

    let backup_dir = target_dir.join(".tci-backup");
    safe_remove_dir_tree(target_dir, &backup_dir)
        .map_err(|e| format!("Failed clearing stale backup directory: {}", e))?;

    let mut created_files: Vec<PathBuf> = Vec::new();
    let mut created_dirs: Vec<PathBuf> = Vec::new();
    let mut backed_up_files: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut manifest_files: Vec<InstalledFileEntry> = Vec::new();
    let mut manifest_dirs: Vec<String> = Vec::new();

    let result = if magic == ZSTD_MAGIC {
        extract_tar_zst_stream(
            reader,
            target_dir,
            &backup_dir,
            expected_uncompressed_bytes,
            &mut created_files,
            &mut created_dirs,
            &mut backed_up_files,
            &mut manifest_files,
            &mut manifest_dirs,
            &mut on_progress,
        )
    } else {
        extract_zip_stream(
            reader,
            target_dir,
            &backup_dir,
            &mut created_files,
            &mut created_dirs,
            &mut backed_up_files,
            &mut manifest_files,
            &mut manifest_dirs,
            &mut on_progress,
        )
    };

    let mut staged = StagedExtraction {
        report: ExtractionReport {
            bytes_extracted: 0,
            files: manifest_files,
            directories: manifest_dirs,
        },
        target_dir: target_dir.to_path_buf(),
        backup_dir,
        dir_existed_before,
        created_files,
        created_dirs,
        backed_up_files,
        committed: false,
    };

    match result {
        Ok(bytes_extracted) => {
            staged.report.bytes_extracted = bytes_extracted;
            Ok(staged)
        }
        Err(err) => {
            let rb = staged.rollback();
            if rb.is_clean() {
                Err(err)
            } else {
                Err(format!("{} (ROLLBACK_INCOMPLETE: {})", err, rb.summary()))
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn extract_tar_zst_stream<R: Read, F>(
    reader: R,
    target_dir: &Path,
    backup_dir: &Path,
    expected_uncompressed_bytes: Option<u64>,
    created_files: &mut Vec<PathBuf>,
    created_dirs: &mut Vec<PathBuf>,
    backed_up_files: &mut Vec<(PathBuf, PathBuf)>,
    manifest_files: &mut Vec<InstalledFileEntry>,
    manifest_dirs: &mut Vec<String>,
    on_progress: &mut F,
) -> Result<u64, String>
where
    F: FnMut(InstallProgress),
{
    let decoder = zstd::stream::read::Decoder::new(reader)
        .map_err(|e| format!("Failed to initialize zstd decoder: {}", e))?;
    let mut archive = tar::Archive::new(decoder);

    let total_bytes = expected_uncompressed_bytes.unwrap_or(0);
    let mut bytes_extracted: u64 = 0;
    let mut files_completed: usize = 0;
    let start_time = Instant::now();
    let mut last_emit = Instant::now();
    let mut seen_files_lower: HashSet<String> = HashSet::new();
    let mut seen_dirs_lower: HashSet<String> = HashSet::new();

    let entries = archive
        .entries()
        .map_err(|e| format!("Failed to read tar entries: {}", e))?;

    for entry_res in entries {
        if is_cancelled() {
            return Err("CANCELLED: Installation cancelled by user.".to_string());
        }

        let mut entry = entry_res.map_err(|e| format!("Corrupted tar entry: {}", e))?;
        let entry_type = entry.header().entry_type();

        // Security: never extract symlinks, hardlinks, or device nodes
        if entry_type.is_symlink()
            || entry_type.is_hard_link()
            || entry_type.is_block_special()
            || entry_type.is_character_special()
            || entry_type.is_fifo()
        {
            continue;
        }

        let raw_path = entry
            .path()
            .map_err(|e| format!("Invalid path in tar archive: {}", e))?
            .to_string_lossy()
            .to_string();

        let rel_path = match sanitize_archive_entry_path(&raw_path) {
            Some(p) => p,
            None => continue,
        };
        let rel_str = rel_path.to_string_lossy().replace('\\', "/");
        let out_path = target_dir.join(&rel_path);

        if entry_type.is_dir() {
            let dir_key = rel_str.trim_end_matches('/').to_ascii_lowercase();
            if seen_files_lower.contains(&dir_key) {
                return Err(format!(
                    "SECURITY: Archive contains file/directory case collision '{}'.",
                    rel_str
                ));
            }
            seen_dirs_lower.insert(dir_key);
            ensure_dir_tracked(&out_path, target_dir, created_dirs, manifest_dirs)?;
            continue;
        }

        let file_key = rel_str.to_ascii_lowercase();
        if seen_dirs_lower.contains(&file_key) {
            return Err(format!(
                "SECURITY: Archive contains file/directory case collision '{}'.",
                rel_str
            ));
        }
        if !seen_files_lower.insert(file_key) {
            return Err(format!(
                "SECURITY: Archive contains duplicate or case-colliding path '{}'.",
                rel_str
            ));
        }

        if let Some(parent) = out_path.parent() {
            if let Ok(rel_parent) = parent.strip_prefix(target_dir) {
                let mut acc = PathBuf::new();
                for comp in rel_parent.components() {
                    acc.push(comp);
                    let pk = acc.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                    if seen_files_lower.contains(&pk) {
                        return Err(format!(
                            "SECURITY: Archive contains file/directory case collision '{}'.",
                            rel_str
                        ));
                    }
                    seen_dirs_lower.insert(pk);
                }
            }
            ensure_dir_tracked(parent, target_dir, created_dirs, manifest_dirs)?;
        }

        if is_reparse_point(&out_path) {
            return Err(format!(
                "Refusing to overwrite symlink or reparse point: {:?}",
                out_path
            ));
        }

        check_extraction_limits(0, bytes_extracted, files_completed + 1)?;
        backup_if_exists(&out_path, target_dir, backup_dir, backed_up_files, created_files)?;

        let mut outfile = safe_create_file(target_dir, &out_path)?;
        let mut hasher = Sha256::new();
        let mut file_size: u64 = 0;
        let mut buffer = vec![0u8; 262_144]; // 256 KB buffer for fast I/O

        loop {
            if is_cancelled() {
                return Err("CANCELLED: Installation cancelled by user.".to_string());
            }
            let n = entry
                .read(&mut buffer)
                .map_err(|e| format!("Failed reading {}: {}", rel_str, e))?;
            if n == 0 {
                break;
            }
            bytes_extracted = bytes_extracted.saturating_add(n as u64);
            file_size += n as u64;
            check_extraction_limits(file_size, bytes_extracted, files_completed + 1)?;
            io::Write::write_all(&mut outfile, &buffer[..n])
                .map_err(|e| format!("Failed writing {}: {}", rel_str, e))?;
            hasher.update(&buffer[..n]);

            if last_emit.elapsed().as_millis() >= 33 {
                last_emit = Instant::now();
                let elapsed_secs = start_time.elapsed().as_secs_f64().max(0.001);
                let speed_bps = (bytes_extracted as f64 / elapsed_secs) as u64;
                let effective_total = total_bytes.max(bytes_extracted);
                let remaining = effective_total.saturating_sub(bytes_extracted);
                let eta_seconds = remaining.checked_div(speed_bps).unwrap_or(0);
                let percent = if effective_total > 0 {
                    ((bytes_extracted as f64 / effective_total as f64) * 100.0).min(99.0)
                } else {
                    50.0
                };

                on_progress(InstallProgress {
                    stage: "extracting".into(),
                    current_file: rel_str.clone(),
                    files_completed: files_completed + 1,
                    total_files: files_completed + 1,
                    bytes_extracted,
                    total_bytes: effective_total,
                    speed_bps,
                    eta_seconds,
                    percent,
                });
            }
        }

        files_completed += 1;
        let sha_hex = to_hex(&hasher.finalize());
        manifest_files.push(InstalledFileEntry {
            relative_path: rel_str,
            size: file_size,
            sha256: sha_hex,
        });
    }

    Ok(bytes_extracted)
}

#[allow(clippy::too_many_arguments)]
fn extract_zip_stream<R: Read + Seek, F>(
    reader: R,
    target_dir: &Path,
    backup_dir: &Path,
    created_files: &mut Vec<PathBuf>,
    created_dirs: &mut Vec<PathBuf>,
    backed_up_files: &mut Vec<(PathBuf, PathBuf)>,
    manifest_files: &mut Vec<InstalledFileEntry>,
    manifest_dirs: &mut Vec<String>,
    on_progress: &mut F,
) -> Result<u64, String>
where
    F: FnMut(InstallProgress),
{
    let mut archive =
        ZipArchive::new(reader).map_err(|e| format!("Failed to read archive: {}", e))?;
    let total_files = archive.len();
    if total_files > MAX_FILE_COUNT {
        return Err("Archive exceeds maximum safe file count limit (50,000 files).".to_string());
    }

    let mut total_uncompressed_bytes: u64 = 0;
    for i in 0..total_files {
        if let Ok(file) = archive.by_index(i) {
            total_uncompressed_bytes = total_uncompressed_bytes.saturating_add(file.size());
        }
    }

    let mut bytes_extracted: u64 = 0;
    let mut files_completed: usize = 0;
    let start_time = Instant::now();
    let mut last_emit = Instant::now();
    let mut seen_files_lower: HashSet<String> = HashSet::new();
    let mut seen_dirs_lower: HashSet<String> = HashSet::new();

    for i in 0..total_files {
        if is_cancelled() {
            return Err("CANCELLED: Installation cancelled by user.".to_string());
        }

        let mut file = archive
            .by_index(i)
            .map_err(|e| format!("Failed to read entry {}: {}", i, e))?;

        // Security: never extract symlinks
        if file.is_symlink() {
            continue;
        }

        let raw_name = file
            .name()
            .map_err(|e| format!("Invalid ZIP entry name at index {}: {}", i, e))?
            .to_string();
        let rel_path = match sanitize_archive_entry_path(&raw_name) {
            Some(p) => p,
            None => continue,
        };
        let rel_str = rel_path.to_string_lossy().replace('\\', "/");
        let out_path = target_dir.join(&rel_path);

        if file.is_dir() {
            let dir_key = rel_str.trim_end_matches('/').to_ascii_lowercase();
            if seen_files_lower.contains(&dir_key) {
                return Err(format!(
                    "SECURITY: Archive contains file/directory case collision '{}'.",
                    rel_str
                ));
            }
            seen_dirs_lower.insert(dir_key);
            ensure_dir_tracked(&out_path, target_dir, created_dirs, manifest_dirs)?;
        } else {
            let file_key = rel_str.to_ascii_lowercase();
            if seen_dirs_lower.contains(&file_key) {
                return Err(format!(
                    "SECURITY: Archive contains file/directory case collision '{}'.",
                    rel_str
                ));
            }
            if !seen_files_lower.insert(file_key) {
                return Err(format!(
                    "SECURITY: Archive contains duplicate or case-colliding path '{}'.",
                    rel_str
                ));
            }
            let entry_compressed_size = file.compressed_size();
            check_compression_ratio(entry_compressed_size, file.size())?;

            if let Some(parent) = out_path.parent() {
                if let Ok(rel_parent) = parent.strip_prefix(target_dir) {
                    let mut acc = PathBuf::new();
                    for comp in rel_parent.components() {
                        acc.push(comp);
                        let pk = acc.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                        if seen_files_lower.contains(&pk) {
                            return Err(format!(
                                "SECURITY: Archive contains file/directory case collision '{}'.",
                                rel_str
                            ));
                        }
                        seen_dirs_lower.insert(pk);
                    }
                }
                ensure_dir_tracked(parent, target_dir, created_dirs, manifest_dirs)?;
            }

            if is_reparse_point(&out_path) {
                return Err(format!(
                    "Refusing to overwrite symlink or reparse point: {:?}",
                    out_path
                ));
            }

            files_completed += 1;
            check_extraction_limits(0, bytes_extracted, files_completed)?;
            backup_if_exists(&out_path, target_dir, backup_dir, backed_up_files, created_files)?;

            let mut outfile = safe_create_file(target_dir, &out_path)?;

            let mut hasher = Sha256::new();
            let mut file_size: u64 = 0;
            let mut buffer = [0u8; 65536];
            loop {
                if is_cancelled() {
                    return Err("CANCELLED: Installation cancelled by user.".to_string());
                }

                let n = file
                    .read(&mut buffer)
                    .map_err(|e| format!("Failed reading file {}: {}", raw_name, e))?;
                if n == 0 {
                    break;
                }
                bytes_extracted = bytes_extracted.saturating_add(n as u64);
                file_size += n as u64;
                check_extraction_limits(file_size, bytes_extracted, files_completed)?;
                check_compression_ratio(entry_compressed_size, file_size)?;
                io::Write::write_all(&mut outfile, &buffer[..n])
                    .map_err(|e| format!("Failed writing file {}: {}", raw_name, e))?;

                hasher.update(&buffer[..n]);

                let is_last_chunk = file_size == file.size();
                if is_last_chunk || last_emit.elapsed().as_millis() >= 33 {
                    last_emit = Instant::now();
                    let elapsed_secs = start_time.elapsed().as_secs_f64().max(0.001);
                    let speed_bps = (bytes_extracted as f64 / elapsed_secs) as u64;
                    let remaining = total_uncompressed_bytes.saturating_sub(bytes_extracted);
                    let eta_seconds = remaining.checked_div(speed_bps).unwrap_or(0);
                    let percent = if total_uncompressed_bytes > 0 {
                        (bytes_extracted as f64 / total_uncompressed_bytes as f64) * 100.0
                    } else {
                        100.0
                    };

                    on_progress(InstallProgress {
                        stage: "extracting".into(),
                        current_file: rel_str.clone(),
                        files_completed: i + 1,
                        total_files,
                        bytes_extracted,
                        total_bytes: total_uncompressed_bytes,
                        speed_bps,
                        eta_seconds,
                        percent: percent.min(99.0),
                    });
                }
            }

            if file_size != file.size() {
                return Err(format!(
                    "SECURITY: ZIP entry '{}' decompressed byte count ({}) does not match Central Directory header ({}).",
                    rel_str, file_size, file.size()
                ));
            }

            manifest_files.push(InstalledFileEntry {
                relative_path: rel_str,
                size: file_size,
                sha256: to_hex(&hasher.finalize()),
            });
        }
    }

    Ok(bytes_extracted)
}

fn ensure_dir_tracked(
    dir: &Path,
    target_root: &Path,
    created_dirs: &mut Vec<PathBuf>,
    manifest_dirs: &mut Vec<String>,
) -> Result<(), String> {
    if dir == target_root {
        return Ok(());
    }
    let newly_created = safe_create_dir_all(target_root, dir)?;
    created_dirs.extend(newly_created);

    let mut stack = Vec::new();
    let mut curr = dir;
    while curr != target_root && curr.starts_with(target_root) {
        stack.push(curr.to_path_buf());
        match curr.parent() {
            Some(p) => curr = p,
            None => break,
        }
    }
    for d in stack.into_iter().rev() {
        if let Ok(rel) = d.strip_prefix(target_root) {
            let rel_s = rel.to_string_lossy().replace('\\', "/");
            if !rel_s.is_empty() && !manifest_dirs.contains(&rel_s) {
                manifest_dirs.push(rel_s);
            }
        }
    }
    Ok(())
}

fn backup_if_exists(
    out_path: &Path,
    target_root: &Path,
    backup_dir: &Path,
    backed_up_files: &mut Vec<(PathBuf, PathBuf)>,
    created_files: &mut Vec<PathBuf>,
) -> Result<(), String> {
    if fs::symlink_metadata(out_path).is_ok() {
        if is_reparse_point(out_path) {
            return Err(format!(
                "SECURITY: Refusing to back up or overwrite reparse point {:?}",
                out_path
            ));
        }
        verify_path_contained_no_reparse(target_root, out_path)?;
        let rel = out_path.strip_prefix(target_root).map_err(|_| {
            format!(
                "SECURITY: File {:?} is outside target root {:?}.",
                out_path, target_root
            )
        })?;
        let b_path = backup_dir.join(rel);
        if let Some(p) = b_path.parent() {
            safe_create_dir_all(target_root, p)
                .map_err(|e| format!("Failed creating backup directory {:?}: {}", p, e))?;
        }
        let mut src = safe_open_read(target_root, out_path)?;
        let mut dst = safe_create_file(target_root, &b_path)?;
        io::copy(&mut src, &mut dst)
            .map_err(|e| format!("Failed copying {:?} to backup {:?}: {}", out_path, b_path, e))?;
        dst.sync_all()
            .map_err(|e| format!("Failed flushing backup {:?}: {}", b_path, e))?;
        backed_up_files.push((b_path, out_path.to_path_buf()));
        return Ok(());
    }
    created_files.push(out_path.to_path_buf());
    Ok(())
}

fn to_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{:02x}", b);
    }
    s
}

/// Removes stale files and empty stale directories left over from a previous version
/// after an in-place upgrade, using handle-verified reparse containment (`safe_fs`).
pub fn cleanup_stale_upgrade_files(
    target_dir: &Path,
    old_manifest: &InstallManifest,
    new_files: &[InstalledFileEntry],
) {
    if is_reparse_point(target_dir) {
        return;
    }

    let new_set: HashSet<String> = new_files
        .iter()
        .map(|f| f.relative_path.replace('\\', "/").to_lowercase())
        .collect();

    for old_file in &old_manifest.files {
        let key = old_file.relative_path.replace('\\', "/").to_lowercase();
        if !new_set.contains(&key) {
            if let Some(clean_rel) = sanitize_archive_entry_path(&old_file.relative_path) {
                let stale_path = target_dir.join(clean_rel);
                let _ = safe_remove_file(target_dir, &stale_path);
            }
        }
    }

    // Prune empty stale directories deepest-first
    let mut old_dirs = old_manifest.directories.clone();
    old_dirs.sort_by_key(|b| std::cmp::Reverse(b.len()));
    for old_dir in old_dirs {
        if let Some(clean_rel) = sanitize_archive_entry_path(&old_dir) {
            let dir_path = target_dir.join(clean_rel);
            let _ = safe_remove_empty_dir(target_dir, &dir_path);
        }
    }
}

/// Atomically writes the installation manifest to both `<install_dir>\.tci\manifest.json`
/// and `%LOCALAPPDATA%\tci\<app_id>\manifest.json` so the uninstaller always knows
/// the exact list of installed files, directories, certificates, and registry snapshots.
pub fn write_install_manifest(manifest: &InstallManifest) -> Result<(), String> {
    let install_dir = Path::new(&manifest.install_dir);
    let tci_dir = install_dir.join(".tci");
    verify_path_contained_no_reparse(install_dir, &tci_dir)?;
    safe_create_dir_all(install_dir, &tci_dir)?;
    verify_path_contained_no_reparse(install_dir, &tci_dir)?;

    let json = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("Failed to serialize install manifest: {}", e))?;

    let manifest_file = tci_dir.join("manifest.json");
    verify_path_contained_no_reparse(install_dir, &manifest_file)?;
    atomic_write_file(&manifest_file, &json)?;

    if let Some(local_data) = dirs::data_local_dir() {
        let backup_dir = local_data.join("tci").join(&manifest.app_id);
        if fs::create_dir_all(&backup_dir).is_ok() {
            let _ = atomic_write_file(&backup_dir.join("manifest.json"), &json);
        }
    }

    Ok(())
}

pub fn read_install_manifest(install_dir: &Path, app_id: &str) -> Option<InstallManifest> {
    let local_manifest = install_dir.join(".tci").join("manifest.json");
    if verify_path_contained_no_reparse(install_dir, &local_manifest).is_ok() {
        if let Ok(bytes) = fs::read(&local_manifest) {
            if let Ok(m) = serde_json::from_slice::<InstallManifest>(&bytes) {
                return Some(m);
            }
        }
    }
    if let Some(local_data) = dirs::data_local_dir() {
        let backup = local_data
            .join("tci")
            .join(app_id)
            .join("manifest.json");
        if let Ok(bytes) = fs::read(&backup) {
            if let Ok(m) = serde_json::from_slice::<InstallManifest>(&bytes) {
                return Some(m);
            }
        }
    }
    None
}

/// Streams and extracts the payload from the best available source inside a `StagedExtraction` transaction.
pub fn extract_from_best_source_staged<F>(
    target_dir: &Path,
    expected_uncompressed_bytes: Option<u64>,
    mut on_progress: F,
) -> Result<StagedExtraction, String>
where
    F: FnMut(InstallProgress),
{
    // 1. Check appended SFX footer in current executable (streaming from disk, constant memory)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(footer) = read_footer_from_current_exe() {
            crate::footer::verify_sfx_footer(&exe_path, &footer)?;

            if footer.payload_size > 0 {
                let mut section =
                    SectionReader::open(&exe_path, footer.payload_offset, footer.payload_size)
                        .map_err(|e| format!("Failed opening appended payload section: {}", e))?;

                if footer.format_version >= 3 || footer.payload_sha256 != [0u8; 32] {
                    on_progress(InstallProgress {
                        stage: "verifying".into(),
                        current_file: "Verifying payload integrity (SHA-256)...".into(),
                        files_completed: 0,
                        total_files: 1,
                        bytes_extracted: 0,
                        total_bytes: footer.payload_size,
                        speed_bps: 0,
                        eta_seconds: 0,
                        percent: 1.0,
                    });
                    verify_section_sha256(&mut section, &footer.payload_sha256)?;
                }

                return extract_payload_staged(
                    section,
                    target_dir,
                    expected_uncompressed_bytes,
                    on_progress,
                );
            }
        }
    }

    // 2. Check embedded slice or (debug-only) external file
    let payload_bytes = get_embedded_or_external_payload()?;
    extract_payload_staged(
        Cursor::new(payload_bytes),
        target_dir,
        expected_uncompressed_bytes,
        on_progress,
    )
}

/// Streams and extracts the payload from the best available source and commits immediately.
pub fn extract_from_best_source<F>(
    target_dir: &Path,
    expected_uncompressed_bytes: Option<u64>,
    on_progress: F,
) -> Result<ExtractionReport, String>
where
    F: FnMut(InstallProgress),
{
    let staged = extract_from_best_source_staged(target_dir, expected_uncompressed_bytes, on_progress)?;
    let report = staged.report.clone();
    staged.commit();
    Ok(report)
}

pub fn get_embedded_or_external_payload() -> Result<Vec<u8>, String> {
    if let Some(embedded) = EMBEDDED_PAYLOAD.get() {
        if embedded.len() > 22 {
            return Ok(embedded.to_vec());
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(footer) = read_footer_from_current_exe() {
            crate::footer::verify_sfx_footer(&exe_path, &footer)?;

            if footer.payload_size > 0 {
                let mut section =
                    SectionReader::open(&exe_path, footer.payload_offset, footer.payload_size)
                        .map_err(|e| format!("Failed opening appended payload: {}", e))?;
                verify_section_sha256(&mut section, &footer.payload_sha256)?;
                let mut buf = Vec::with_capacity(footer.payload_size as usize);
                section
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("Failed reading appended payload: {}", e))?;
                return Ok(buf);
            }
        }

        #[cfg(debug_assertions)]
        if let Some(parent) = exe_path.parent() {
            for name in ["app_payload.tar.zst", "app_payload.zip"] {
                let beside = parent.join(name);
                if beside.exists() {
                    return fs::read(&beside)
                        .map_err(|e| format!("Failed reading payload file: {}", e));
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    for rel in [
        "payload/app_payload.tar.zst",
        "payload/app_payload.zip",
        "src-tauri/payload/app_payload.tar.zst",
        "src-tauri/payload/app_payload.zip",
    ] {
        let p = PathBuf::from(rel);
        if p.exists() {
            return fs::read(&p).map_err(|e| format!("Failed reading cwd payload: {}", e));
        }
    }

    if let Some(embedded) = EMBEDDED_PAYLOAD.get() {
        if !embedded.is_empty() {
            return Ok(embedded.to_vec());
        }
    }

    Err("No application payload found. Ensure the installer was built via `tci build`.".to_string())
}
