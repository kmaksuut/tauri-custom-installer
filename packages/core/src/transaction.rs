use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use crate::certs::remove_certificate_by_thumbprint;
use crate::extractor::StagedExtraction;
use crate::models::{InstalledCertificateEntry, RegistrySnapshot};
use crate::registry::restore_and_remove_registry_entries;
use crate::safe_fs::{
    atomic_write_file, is_reparse_point, safe_create_dir_all, safe_create_file, safe_open_read,
    safe_remove_empty_dir, safe_remove_file, verify_path_contained_no_reparse,
};

#[derive(Debug, Clone)]
pub enum RegistryValueBackup {
    NotPresent,
    #[cfg(target_os = "windows")]
    ExistingRaw {
        reg_type: winreg::enums::RegType,
        bytes: Vec<u8>,
    },
}

#[derive(Debug, Clone)]
pub struct HookRegistryUndoEntry {
    pub hive: String,
    pub subkey: String,
    pub value_name: String,
    pub key_created_by_hook: bool,
    pub previous_value: RegistryValueBackup,
}

enum TxUndoOp {
    RemoveCreatedFile(PathBuf),
    RemoveExternalFile(PathBuf),
    RemoveCreatedDir(PathBuf),
    RestoreBackedUpFile {
        original_path: PathBuf,
        backup_path: PathBuf,
        contained_in_target_dir: bool,
    },
    RestoreHookRegistry(HookRegistryUndoEntry),
    RemoveCertificate(InstalledCertificateEntry),
    RestoreMainRegistry {
        snapshot: RegistrySnapshot,
    },
    RollbackExtraction(StagedExtraction),
}

fn create_exclusive_backup_file(path: &Path) -> Result<File, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|e| format!("Failed creating transaction backup file {:?}: {}", path, e))
    }
    #[cfg(not(target_os = "windows"))]
    {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|e| format!("Failed creating transaction backup file {:?}: {}", path, e))
    }
}

/// Full-lifecycle installation transaction journal covering:
/// - Pre-install & post-install hooks (files, directories, registry snapshots, certificates)
/// - Staged file extraction & backup restoration
/// - Auxiliary files (`uninstall.exe`, `.tci/onboarding.json`, `.tci/manifest.json`)
/// - Desktop / Start Menu shortcuts (including backing up & restoring pre-existing `.lnk` files)
/// - Windows Registry entries & snapshots
/// - Newly enrolled certificates (`added_by_tci == true`)
///
/// Automatically rolls back in reverse LIFO order on drop unless `commit()` is called.
pub struct InstallTransaction {
    pub target_dir: PathBuf,
    pub app_id: String,
    pub app_name: String,
    pub executable_name: String,
    pub install_scope: String,
    pub url_schemes: Vec<String>,
    pub file_associations: Vec<String>,
    tx_backup_dir: PathBuf,
    fallback_backup_dir: PathBuf,
    next_backup_id: u64,
    dir_existed_before: bool,
    undo_ops: Vec<TxUndoOp>,
    committed: bool,
}

impl InstallTransaction {
    #[allow(clippy::too_many_arguments)]
    pub fn begin(
        target_dir: PathBuf,
        app_id: String,
        app_name: String,
        executable_name: String,
        install_scope: String,
        url_schemes: Vec<String>,
        file_associations: Vec<String>,
    ) -> Self {
        let dir_existed_before = target_dir.exists();
        let tx_backup_dir = target_dir.join(".tci-tx-backup");
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let fallback_backup_dir =
            std::env::temp_dir().join(format!("tci-tx-ext-{}-{}", std::process::id(), nonce));

        Self {
            target_dir,
            app_id,
            app_name,
            executable_name,
            install_scope,
            url_schemes,
            file_associations,
            tx_backup_dir,
            fallback_backup_dir,
            next_backup_id: 0,
            dir_existed_before,
            undo_ops: Vec::new(),
            committed: false,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        staged_extraction: StagedExtraction,
        target_dir: PathBuf,
        app_id: String,
        app_name: String,
        executable_name: String,
        install_scope: String,
        url_schemes: Vec<String>,
        file_associations: Vec<String>,
    ) -> Self {
        let mut tx = Self::begin(
            target_dir,
            app_id,
            app_name,
            executable_name,
            install_scope,
            url_schemes,
            file_associations,
        );
        tx.attach_staged_extraction(staged_extraction);
        tx
    }

    pub fn attach_staged_extraction(&mut self, staged: StagedExtraction) {
        self.undo_ops.push(TxUndoOp::RollbackExtraction(staged));
    }

    fn ensure_backup_dir(&mut self, prefer_target_dir: bool) -> Result<PathBuf, String> {
        let chosen = if prefer_target_dir && self.target_dir.exists() {
            if is_reparse_point(&self.target_dir) {
                return Err(format!(
                    "SECURITY: Target directory {:?} is a reparse point.",
                    self.target_dir
                ));
            }
            &self.tx_backup_dir
        } else {
            &self.fallback_backup_dir
        };

        if is_reparse_point(chosen) {
            return Err(format!(
                "SECURITY: Backup directory {:?} is a reparse point.",
                chosen
            ));
        }
        if !chosen.exists() {
            fs::create_dir_all(chosen)
                .map_err(|e| format!("Failed creating transaction backup dir {:?}: {}", chosen, e))?;
        }
        Ok(chosen.clone())
    }

    /// Backs up an existing regular file inside `target_dir` before overwrite, or tracks it for
    /// deletion on rollback if it does not yet exist.
    pub fn backup_or_track_file(&mut self, path: &Path) -> Result<(), String> {
        if is_reparse_point(path) {
            return Err(format!(
                "SECURITY: Refusing to back up or overwrite reparse point {:?}",
                path
            ));
        }
        if self.target_dir.exists() {
            verify_path_contained_no_reparse(&self.target_dir, path)?;
        } else if !path.starts_with(&self.target_dir) {
            return Err(format!(
                "SECURITY: File path {:?} is outside target directory {:?}.",
                path, self.target_dir
            ));
        }

        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.is_dir() {
                return Err(format!(
                    "Refusing to overwrite directory {:?} with a file.",
                    path
                ));
            }
            let backup_dir = self.ensure_backup_dir(true)?;
            let id = self.next_backup_id;
            self.next_backup_id += 1;
            let backup_path = backup_dir.join(format!("bak-{}.bin", id));

            let mut src = safe_open_read(&self.target_dir, path)?;
            let mut dst = create_exclusive_backup_file(&backup_path)?;
            io::copy(&mut src, &mut dst)
                .map_err(|e| format!("Failed backing up {:?}: {}", path, e))?;
            dst.sync_all()
                .map_err(|e| format!("Failed flushing backup {:?}: {}", backup_path, e))?;

            self.undo_ops.push(TxUndoOp::RestoreBackedUpFile {
                original_path: path.to_path_buf(),
                backup_path,
                contained_in_target_dir: true,
            });
        } else {
            self.undo_ops
                .push(TxUndoOp::RemoveCreatedFile(path.to_path_buf()));
        }

        Ok(())
    }

    /// Backs up an existing regular file outside `target_dir` (such as a Desktop/Start Menu `.lnk`
    /// shortcut) before overwrite, or tracks it for deletion on rollback if newly created.
    pub fn backup_or_track_external_file(&mut self, path: &Path) -> Result<(), String> {
        if is_reparse_point(path) || path.parent().map(is_reparse_point).unwrap_or(false) {
            return Err(format!(
                "SECURITY: Refusing to modify shortcut through reparse point {:?}",
                path
            ));
        }

        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.is_dir() {
                return Err(format!(
                    "Refusing to overwrite directory {:?} with a shortcut file.",
                    path
                ));
            }
            let backup_dir = self.ensure_backup_dir(false)?;
            let id = self.next_backup_id;
            self.next_backup_id += 1;
            let backup_path = backup_dir.join(format!("ext-{}.bin", id));

            let mut src = File::open(path)
                .map_err(|e| format!("Failed opening external file {:?} for backup: {}", path, e))?;
            let mut dst = create_exclusive_backup_file(&backup_path)?;
            io::copy(&mut src, &mut dst)
                .map_err(|e| format!("Failed backing up external file {:?}: {}", path, e))?;
            dst.sync_all()
                .map_err(|e| format!("Failed flushing backup {:?}: {}", backup_path, e))?;

            self.undo_ops.push(TxUndoOp::RestoreBackedUpFile {
                original_path: path.to_path_buf(),
                backup_path,
                contained_in_target_dir: false,
            });
        } else {
            self.undo_ops
                .push(TxUndoOp::RemoveExternalFile(path.to_path_buf()));
        }

        Ok(())
    }

    pub fn track_created_dirs(&mut self, dirs: Vec<PathBuf>) {
        for d in dirs {
            self.undo_ops.push(TxUndoOp::RemoveCreatedDir(d));
        }
    }

    pub fn record_hook_registry_undo(&mut self, entry: HookRegistryUndoEntry) {
        self.undo_ops.push(TxUndoOp::RestoreHookRegistry(entry));
    }

    pub fn record_certificate(&mut self, entry: InstalledCertificateEntry) {
        self.undo_ops.push(TxUndoOp::RemoveCertificate(entry));
    }

    pub fn record_main_registry(&mut self, snapshot: RegistrySnapshot) {
        self.undo_ops
            .push(TxUndoOp::RestoreMainRegistry { snapshot });
    }

    /// Commits the transaction, discarding temporary `.tci-backup` and `.tci-tx-backup` files.
    pub fn commit(mut self) {
        for op in self.undo_ops.drain(..) {
            if let TxUndoOp::RollbackExtraction(staged) = op {
                staged.commit();
            }
        }
        let _ = fs::remove_dir_all(&self.tx_backup_dir);
        let _ = fs::remove_dir_all(&self.fallback_backup_dir);
        self.committed = true;
    }

    /// Rolls back all side effects in reverse LIFO order:
    /// post-install hooks -> registry -> certificates -> shortcuts -> auxiliary files ->
    /// staged extraction & backup restore -> pre-install hooks.
    pub fn rollback(mut self) {
        self.rollback_inner();
        self.committed = true;
    }

    fn rollback_inner(&mut self) {
        while let Some(op) = self.undo_ops.pop() {
            match op {
                TxUndoOp::RemoveCreatedFile(path) => {
                    let _ = safe_remove_file(&self.target_dir, &path);
                }
                TxUndoOp::RemoveExternalFile(path) => {
                    if fs::symlink_metadata(&path).is_ok() && !is_reparse_point(&path) {
                        let _ = fs::remove_file(&path);
                    }
                }
                TxUndoOp::RemoveCreatedDir(dir) => {
                    let _ = safe_remove_empty_dir(&self.target_dir, &dir);
                }
                TxUndoOp::RestoreBackedUpFile {
                    original_path,
                    backup_path,
                    contained_in_target_dir,
                } => {
                    if !backup_path.exists() {
                        continue;
                    }
                    if contained_in_target_dir {
                        if verify_path_contained_no_reparse(&self.target_dir, &original_path)
                            .is_ok()
                        {
                            if let Some(parent) = original_path.parent() {
                                if parent != self.target_dir {
                                    let _ = safe_create_dir_all(&self.target_dir, parent);
                                }
                            }
                            if let (Ok(mut src), Ok(mut dst)) = (
                                File::open(&backup_path),
                                safe_create_file(&self.target_dir, &original_path),
                            ) {
                                if io::copy(&mut src, &mut dst).is_ok() {
                                    let _ = dst.sync_all();
                                }
                            }
                        }
                    } else if !is_reparse_point(&original_path)
                        && !original_path
                            .parent()
                            .map(is_reparse_point)
                            .unwrap_or(false)
                    {
                        if let Ok(bytes) = fs::read(&backup_path) {
                            let _ = atomic_write_file(&original_path, &bytes);
                        }
                    }
                    let _ = fs::remove_file(&backup_path);
                }
                TxUndoOp::RestoreHookRegistry(entry) => {
                    restore_hook_registry_entry(&entry);
                }
                TxUndoOp::RemoveCertificate(cert) => {
                    if cert.added_by_tci {
                        let _ = remove_certificate_by_thumbprint(
                            &cert.sha256_thumbprint,
                            &cert.store,
                            &cert.scope,
                        );
                    }
                }
                TxUndoOp::RestoreMainRegistry { snapshot } => {
                    let _ = restore_and_remove_registry_entries(
                        &self.app_id,
                        &self.app_name,
                        Some(&self.install_scope),
                        Some(&self.executable_name),
                        &self.url_schemes,
                        &self.file_associations,
                        Some(&self.target_dir.to_string_lossy()),
                        Some(&snapshot),
                    );
                }
                TxUndoOp::RollbackExtraction(staged) => {
                    staged.rollback();
                }
            }
        }

        let _ = fs::remove_dir_all(&self.tx_backup_dir);
        let _ = fs::remove_dir_all(&self.fallback_backup_dir);
        if !self.dir_existed_before {
            let _ = fs::remove_dir(&self.target_dir);
        }
    }
}

impl Drop for InstallTransaction {
    fn drop(&mut self) {
        if !self.committed {
            self.rollback_inner();
        }
    }
}

pub fn restore_hook_registry_entry(entry: &HookRegistryUndoEntry) {
    #[cfg(target_os = "windows")]
    {
        use std::borrow::Cow;
        use winreg::enums::*;
        use winreg::{RegKey, RegValue};

        let root = if entry.hive.eq_ignore_ascii_case("HKLM") {
            RegKey::predef(HKEY_LOCAL_MACHINE)
        } else {
            RegKey::predef(HKEY_CURRENT_USER)
        };

        match &entry.previous_value {
            RegistryValueBackup::ExistingRaw { reg_type, bytes } => {
                if let Ok((sub, _)) = root.create_subkey(&entry.subkey) {
                    let rv = RegValue {
                        bytes: Cow::Borrowed(bytes.as_slice()),
                        vtype: reg_type.clone(),
                    };
                    let _ = sub.set_raw_value(&entry.value_name, &rv);
                }
            }
            RegistryValueBackup::NotPresent => {
                if let Ok(sub) = root.open_subkey_with_flags(&entry.subkey, KEY_READ | KEY_WRITE) {
                    let _ = sub.delete_value(&entry.value_name);
                }
                if entry.key_created_by_hook {
                    let _ = root.delete_subkey(&entry.subkey);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = entry;
    }
}
