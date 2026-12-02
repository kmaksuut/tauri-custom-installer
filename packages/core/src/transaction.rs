use std::path::PathBuf;
use crate::certs::remove_certificate_by_thumbprint;
use crate::extractor::StagedExtraction;
use crate::models::{InstalledCertificateEntry, RegistrySnapshot};
use crate::registry::restore_and_remove_registry_entries;
use crate::safe_fs::safe_remove_file;
use crate::shortcuts::remove_shortcuts;

/// Full-lifecycle installation transaction journal covering:
/// - Staged file extraction & backup restoration
/// - Created auxiliary files (`uninstall.exe`, `.tci/onboarding.json`, `.tci/manifest.json`, hook files)
/// - Created desktop / start-menu shortcuts
/// - Windows Registry entries & snapshots
/// - Newly enrolled certificates (`added_by_tci == true`)
pub struct InstallTransaction {
    pub staged_extraction: Option<StagedExtraction>,
    pub target_dir: PathBuf,
    pub created_extra_files: Vec<PathBuf>,
    pub shortcuts_created: Vec<String>,
    pub registry_snapshot: Option<RegistrySnapshot>,
    pub registry_applied: bool,
    pub app_id: String,
    pub app_name: String,
    pub executable_name: String,
    pub install_scope: String,
    pub url_schemes: Vec<String>,
    pub file_associations: Vec<String>,
    pub installed_certificates: Vec<InstalledCertificateEntry>,
}

impl InstallTransaction {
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
        Self {
            staged_extraction: Some(staged_extraction),
            target_dir,
            created_extra_files: Vec::new(),
            shortcuts_created: Vec::new(),
            registry_snapshot: None,
            registry_applied: false,
            app_id,
            app_name,
            executable_name,
            install_scope,
            url_schemes,
            file_associations,
            installed_certificates: Vec::new(),
        }
    }

    /// Commits the transaction, discarding temporary `.tci-backup` files.
    pub fn commit(mut self) {
        if let Some(staged) = self.staged_extraction.take() {
            staged.commit();
        }
    }

    /// Rolls back all side effects in reverse dependency order:
    /// certificates -> registry -> shortcuts -> auxiliary/hook files -> extracted payload & backup restore.
    pub fn rollback(mut self) {
        for cert in self.installed_certificates.iter().rev() {
            if cert.added_by_tci {
                let _ = remove_certificate_by_thumbprint(
                    &cert.sha256_thumbprint,
                    &cert.store,
                    &cert.scope,
                );
            }
        }

        if self.registry_applied {
            let _ = restore_and_remove_registry_entries(
                &self.app_id,
                &self.app_name,
                Some(&self.install_scope),
                Some(&self.executable_name),
                &self.url_schemes,
                &self.file_associations,
                Some(&self.target_dir.to_string_lossy()),
                self.registry_snapshot.as_ref(),
            );
        }

        if !self.shortcuts_created.is_empty() {
            remove_shortcuts(&self.app_name, None, &self.shortcuts_created);
        }

        for extra in self.created_extra_files.iter().rev() {
            let _ = safe_remove_file(&self.target_dir, extra);
        }

        if let Some(staged) = self.staged_extraction.take() {
            staged.rollback();
        }
    }
}
