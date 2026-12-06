# Security Policy & Architecture Invariants

Security is foundational to `tauri-custom-installer` because installers routinely handle filesystem extraction, Windows Registry entries, certificate stores, and elevated setup flows.

## Supported Versions & Security Advisories

Only the latest patch release (`>= 0.3.1` / `master`) receives active security patches and orchestrator audits. Earlier versions have known security issues and should not be used in production:

| Version | Status | Known Advisories & Remediation |
| --- | --- | --- |
| **`>= 0.3.3` (latest)** | ✅ **Supported** | Includes all `TCI-01`–`TCI-07` security fixes, 5/5 CodeQL hardening fixes (ReDoS, clear-text log, SHA-1 removal, iterative HTML comment stripping), Bun/npm Tauri CLI auto-resolution (`dev --tauri`, `check`, `build`), and npm Trusted Publishing (OIDC SLSA provenance). |
| **`0.3.2`** | ✅ **Supported (upgrade recommended)** | Contains all `TCI-01`–`TCI-07` security fixes and `bin/tci.js` entrypoint fix; upgrade to `>= 0.3.3` for CodeQL hardening and `dev --tauri` / `cert verify` / `winget` CLI fixes. |
| **`0.3.1`** | ⚠️ **Upgrade recommended** | Contains all `TCI-01`–`TCI-07` security fixes; upgrade to `>= 0.3.3` for CLI entrypoint, `dev --tauri`, and CodeQL fixes. |
| **`0.3.0`** | ❌ **Unsupported — Upgrade to `>= 0.3.3`** | Affected by `TCI-01` (elevated cleanup worker `%TEMP%` race), `TCI-02` (`rundll32.exe` binary planting), `TCI-03` (unpinned CLI runtime by default), `TCI-04` (extractor/hook TOCTOU), `TCI-05` (PID-reuse termination race), `TCI-06` (updater `latest.json` SHA-256 in `signature`), plus `zip 2.6.1` and `cross-spawn 7.0.6`. |
| **`< 0.3.0` (`0.2.0`, `0.2.1`)** | ❌ **Unsupported — Upgrade to `>= 0.3.3`** | Affected by all `0.3.0` advisories plus missing SFX V3 Ed25519 signing, missing ownership-verified uninstall/transactional rollback, and `script-src 'unsafe-inline'` CSP. |

## Architectural Security Controls

### 1. Authoritative Manifest Trust Boundary (`TCI-01`, `TCI-05`)
- Security-sensitive fields (`app_name`, `app_id`, `executable_name`, `hooks`, `certificates`, `url_schemes`, `file_associations`, `add_to_path`, `uncompressed_size_bytes`) are read directly by `packages/core` via `get_authoritative_manifest()` from the embedded SFX footer manifest or compiled-in Rust configuration.
- Release builds (`#[cfg(not(debug_assertions))]`) disable external `TCI_MANIFEST_PATH`, cwd config, and external payload file fallbacks, and fail closed if no authoritative manifest is present.
- Untrusted IPC payloads originating from WebView JavaScript cannot alter target registry keys, executable launch targets (`launch_installed_app`), process termination scopes (`kill_running`), or hook actions.

### 2. Native OS Integration (Runtime) & Safe CLI Execution (`TCI-12`)
- Windows Desktop/Start Menu shortcuts (`IShellLinkW`), native folder pickers (`IFileOpenDialog`), UAC relaunch (`ShellExecuteW("runas")`), external HTTP/HTTPS URL opening (`ShellExecuteW("open")` via `validate_external_url`), and certificate store installation (`CertOpenStore` / `CertAddEncodedCertificateToStore`) execute directly through native Win32 COM, Shell, and CryptoAPI bindings.
- `packages/core` never spawns `powershell.exe`, `cmd.exe`, `wscript.exe`, `certutil.exe`, or `rundll32.exe` to execute installation steps.
- CLI execution helpers (`packages/cli/src/utils/exec.ts`) resolve native `.exe` binaries directly with `shell: false`, use `cmd.exe` only for `.cmd`/`.bat` shims with metacharacter escaping, and automatically redact `/p <secret>` arguments before surfacing subprocess errors.

### 3. SFX V3 Ed25519 Signed Manifest & Integrity (`footer.rs` / `sfx.ts`)
- Payload streams are checksummed with SHA-256 and verified before extraction via zero-copy bounded `SectionReader`.
- Signed SFX V3 executables (`TCI_SFX_V3`) bind `runtime_sha256`, `ui_sha256`, `payload_sha256`, `manifest_sha256`, and strict contiguous non-overlapping section offsets/sizes under an Ed25519 publisher signature (`TCI_SFX_V3_SETUP`).
- Compile-time key pinning via `TCI_TRUSTED_PUBKEY_HEX` (and `TCI_REQUIRE_PINNED_V3=1`) causes `tci-runtime` to fail closed on unsigned V1/V2 packages or untrusted signers. When `tci build` has an Ed25519 signing key configured, it automatically derives the public key and compiles `installer/src-tauri` with `TCI_TRUSTED_PUBKEY_HEX` + `TCI_REQUIRE_PINNED_V3=1` (failing closed unless `--allow-unpinned` is passed).
- Stripped uninstaller generation (`write_stripped_uninstaller`) omits payload bytes while preserving V3 section armoring and the pre-signed `TCI_SFX_V3_UNINST` Ed25519 signature.
- **Armoring vs. Encryption**: SHA-256 CTR armoring (`transform_armor_bytes` / `transform_armor_v3_bytes`) is an obfuscation/packaging layer rather than confidentiality encryption; never embed secrets, API keys, or private credentials inside installer UI bundles or manifests.

### 4. Handle-Verified Filesystem, Cleanup Worker & Process Defenses (`safe_fs.rs` / `extractor.rs` / `uninstaller.rs` / `process.rs`)
- Archive entries are normalized and checked with `sanitize_archive_entry_path` (rejects `..`, drive prefixes, null bytes, UNC paths, paths > 1024 chars, and Windows reserved device names).
- Streaming decompression enforces hard limits: `MAX_SINGLE_FILE_BYTES` (4 GB), `MAX_TOTAL_EXTRACTED_BYTES` (16 GB), and `MAX_FILE_COUNT` (50,000 files).
- `safe_fs.rs` enforces handle-verified containment across directory creation (`safe_create_dir_all`), file creation/reading (`safe_create_file`, `safe_open_read`), executable launch locking (`lock_verified_executable` holding `FILE_SHARE_READ` without write/delete share), and deletion (`safe_remove_file`, `safe_remove_empty_dir` via `SetFileInformationByHandle(FileDispositionInfo)`).
- Elevated cleanup workers (`spawn_cleanup_worker`) are written inside restricted-DACL directories (`create_restricted_directory` under `%ProgramData%\tci-cleanup` when elevated) with exclusive creation and `lock_verified_executable` protection before `CreateProcessW`.
- `process.rs` retains verified process handles (`PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE`) and re-verifies image paths + `GetProcessTimes` creation timestamps before `TerminateProcess` to prevent PID-reuse termination races.
- `uninstaller.rs` (`resolve_authoritative_uninstall_dir`) enforces `.tci/manifest.json` + `app_id` + executable ownership verification (`verify_dir_ownership`) and fails closed (`UNVERIFIED_TARGET`) when ownership cannot be proven.

### 5. Full-Lifecycle Transaction Journal & Scope-Aware Registry (`transaction.rs` / `registry.rs`)
- `InstallTransaction` and `StagedExtraction` wrap extraction, atomic manifest writing (`atomic_write_file`), shortcuts, Windows Registry mutations, certificate enrollment, and declarative hooks in a unified rollback journal.
- Registry mutations capture pre-existing `.ext` defaults, URL scheme handlers, and `Run` values into `RegistrySnapshot` and stamp `TciOwnerAppId` ownership markers so uninstall and upgrade cleanup restore prior handlers and stay isolated to the installed hive (`perUser` vs `perMachine`, or `HKCU\Software\tci-sandbox\...` under `TCI_DRY_RUN=1`).

### 6. Mandatory Certificate Pinning, Hooks & Strict CSP (`certs.rs` / `commands.rs` / `lib.rs`)
- Bundled X.509 certificate installation requires a pinned 64-character SHA-256 thumbprint (`MISSING_THUMBPRINT` if omitted), enforces store/scope allow-lists (`Root`, `TrustedPublisher`, `CA`, `My`), requires `allowRootCa: true` for the `Root` store, and tracks `InstalledCertificateEntry` for optional removal on uninstall (`removeOnUninstall`).
- Declarative hooks support `onError: "required" | "bestEffort"`, check `RunBundledExe` exit codes (`expectedExitCodes`), and enforce `is_allowed_hook_registry_key`.
- Release CSP blocks `script-src 'unsafe-inline'` and sets `object-src 'none'`, `base-uri 'self'`, and `frame-ancestors 'none'`.

## Reporting a Vulnerability

Please **do not open public GitHub issues** for security vulnerabilities.
Instead, use GitHub's **Private Vulnerability Reporting** feature on `kmaksuut/tauri-custom-installer` or contact the maintainer privately with:
1. Affected package/module and version
2. Minimal reproduction steps or proof-of-concept
3. Potential impact and suggested remediation

## Automated Security Auditing

Contributors and CI run repository security, UI parity, secret-hygiene, diff, and dependency audits:

```bash
npm run orchestrate:audit
npm run orchestrate:audit:ui
npm run orchestrate:audit:diff
cargo audit
bun audit --audit-level=high
```

## License

This project is licensed under the [MIT License](./LICENSE).
