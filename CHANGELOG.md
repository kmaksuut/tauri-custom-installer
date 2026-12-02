# Changelog

All notable changes to `tauri-custom-installer` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-02

### Security
- **SFX V3 Ed25519 Signed Manifest & Section Map (`TCI-01`)**: Added 360-byte `TCI_SFX_V3` footer with Ed25519 signatures over runtime digest, UI digest, payload digest, manifest digest, and all section offsets/sizes (`TCI_SFX_V3_SETUP` and `TCI_SFX_V3_UNINST`), plus optional compile-time public key pinning (`TCI_TRUSTED_PUBKEY_HEX`) and V3 payload-independent CTR armoring.
- **Strict Canonical Footer Bounds (`TCI-14`)**: `validate_footer_bounds` and `inspectSfxExecutable` now enforce contiguous, non-overlapping section offsets using checked arithmetic.
- **Uninstaller Ownership Verification (`TCI-02`)**: `resolve_authoritative_uninstall_dir` now requires `.tci/manifest.json` + matching `app_id` + executable ownership verification across all resolution sources and fails closed (`UNVERIFIED_TARGET`) when missing.
- **Handle-Verified Reparse-Point & TOCTOU Defenses (`TCI-03`)**: Added `safe_fs.rs` with ancestor junction checks and Windows `CreateFileW(FILE_FLAG_OPEN_REPARSE_POINT)` + `GetFinalPathNameByHandleW` + `SetFileInformationByHandle(FileDispositionInfo)` deletion across uninstaller, stale upgrade cleanup, hooks, and certificate loading.
- **Full-Lifecycle Installation Transaction (`TCI-04`)**: Added `transaction.rs` (`InstallTransaction`) and `StagedExtraction` with atomic `.tci/manifest.json` writes (`atomic_write_file`) so failures in uninstaller writing, shortcuts, registry, certificates, or required hooks roll back all side effects cleanly.
- **Release Fail-Closed Manifest & Payload Boundary (`TCI-05`)**: External/env/cwd manifest and payload fallbacks (`TCI_MANIFEST_PATH`, `installer.config.json`, `app_payload.*`) are gated behind `#[cfg(debug_assertions)]`; release builds refuse IPC metadata fallbacks.
- **Scope-Aware Registry Snapshots & Ownership Markers (`TCI-06`, `TCI-09`)**: Added `TciOwnerAppId` markers and pre-mutation `RegistrySnapshot` capture/restoration for `.ext` file associations, URL schemes, `App Paths`, and `Run` keys, strictly isolated to `perUser` (HKCU) or `perMachine` (HKLM).
- **Mandatory Certificate Thumbprint Pinning & Lifecycle (`TCI-07`, `TCI-08`)**: Disallowed unpinned certificate enrollment (`MISSING_THUMBPRINT`), added `allowRootCa` opt-in for the `Root` store, tracked `InstalledCertificateEntry` in `InstallManifest`, and added safe uninstall certificate removal (`removeOnUninstall`).
- **Pre-Flight Elevation & UAC Helper (`TCI-10`)**: `perMachine` installs now fail fast (`ELEVATION_REQUIRED`) before extraction when un-elevated; added `request_elevation` command via Win32 `ShellExecuteW("runas")` and exposed `InstallerApi.requestElevation()`.
- **Strict CSP Without `'unsafe-inline'` (`TCI-11`)**: Removed `'unsafe-inline'` from `script-src` across `packages/core/src/lib.rs`, `packages/runtime/tauri.conf.json`, and all 5 template configs; externalized `obfuscator.ts` runtime guard to `tci-guard.js`.
- **Authoritative Launch & Fail-Closed Process Scope (`TCI-15`, `TCI-16`)**: `launch_installed_app` and `kill_running` ignore untrusted IPC paths/PIDs and resolve targets strictly from verified installation state; `process.rs` fails closed when `install_dir` is missing or process image paths cannot be queried.
- **Declarative Hook Error Policies (`TCI-17`)**: Added `HookErrorPolicy` (`required` | `bestEffort`) and `expectedExitCodes` to `HookAction`; required hook failures now propagate errors and trigger full transaction rollback.

### Changed
- **CLI Direct Process Spawning (`TCI-12`)**: `exec.ts` resolves native Windows executables directly via `PATH`/`PATHEXT` and spawns with `shell: false`, using `cmd.exe` only for `.cmd`/`.bat` shims with metacharacter escaping.
- **Streaming TAR + Zstd Packager (`TCI-13`)**: `archiver.ts` now streams USTAR blocks via `createStreamingTarStream` and `pipeline` in O(1) memory instead of buffering the entire payload in RAM.
- **Package Exports & npmjs.com Readiness**: Added `"type": "module"` and fixed ESM `"exports"` in `@tauri-custom-installer/client`, added `"publishConfig": { "access": "public" }` across scoped packages, and synchronized all workspace versions (including `packages/runtime/tauri.conf.json`) to `0.3.0`.
- **CI/CD & Documentation**: Hardened `.github/workflows/ci.yml` (`clippy`, `rustsec/audit-check`, tarball checks) and `.github/workflows/release.yml` (tag parity, GitHub Release, and npmjs.com OIDC/`NPM_TOKEN` publishing). Added `llms.txt`, `llms-full.txt`, and `tci cert keygen`.

## [0.2.1] - 2026-11-15

### Added
- Windows certificate enrollment (`tci cert check|generate|verify`), `certs.rs` CryptoAPI integration, and `orchestrate.mjs` parity audits.

## [0.2.0] - 2026-11-01

### Added
- Initial SFX V2 SHA-256 CTR armoring, `.tar.zst` streaming extractor, and React/Three.js/Svelte/Vue/Vanilla templates.
