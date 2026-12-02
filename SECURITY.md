# Security Policy & Architecture Invariants

Security is foundational to `tauri-custom-installer` because installers routinely handle filesystem extraction, Windows Registry entries, certificate stores, and elevated setup flows.

## Supported Versions

Only the latest minor release (`0.3.x` / `master`) receives active security patches and orchestrator audits.

## Architectural Security Controls

### 1. Authoritative Manifest Trust Boundary (`TCI-01`, `TCI-05`)
- Security-sensitive fields (`app_name`, `app_id`, `executable_name`, `hooks`, `certificates`, `url_schemes`, `file_associations`, `add_to_path`, `uncompressed_size_bytes`) are read directly by `packages/core` via `get_authoritative_manifest()` from the embedded SFX footer manifest or compiled-in Rust configuration.
- Release builds (`#[cfg(not(debug_assertions))]`) disable external `TCI_MANIFEST_PATH`, cwd config, and external payload file fallbacks, and fail closed if no authoritative manifest is present.
- Untrusted IPC payloads originating from WebView JavaScript cannot alter target registry keys, executable launch targets (`launch_installed_app`), process termination scopes (`kill_running`), or hook actions.

### 2. Native OS Integration (Runtime) & Safe CLI Execution (`TCI-12`)
- Windows Desktop/Start Menu shortcuts (`IShellLinkW`), native folder pickers (`IFileOpenDialog`), UAC relaunch (`ShellExecuteW("runas")`), and certificate store installation (`CertOpenStore` / `CertAddEncodedCertificateToStore`) execute directly through native Win32 COM, Shell, and CryptoAPI bindings.
- `packages/core` never spawns `powershell.exe`, `cmd.exe`, `wscript.exe`, or `certutil.exe` to execute installation steps.
- CLI execution helpers (`packages/cli/src/utils/exec.ts`) resolve native `.exe` binaries directly with `shell: false`, use `cmd.exe` only for `.cmd`/`.bat` shims with metacharacter escaping, and automatically redact `/p <secret>` arguments before surfacing subprocess errors.

### 3. SFX V3 Ed25519 Signed Manifest & Integrity (`footer.rs` / `sfx.ts`)
- Payload streams are checksummed with SHA-256 and verified before extraction via zero-copy bounded `SectionReader`.
- Signed SFX V3 executables (`TCI_SFX_V3`) bind `runtime_sha256`, `ui_sha256`, `payload_sha256`, `manifest_sha256`, and strict contiguous non-overlapping section offsets/sizes under an Ed25519 publisher signature (`TCI_SFX_V3_SETUP`).
- Compile-time key pinning via `TCI_TRUSTED_PUBKEY_HEX` causes `tci-runtime` to fail closed on unsigned V1/V2 packages or untrusted signers.
- Stripped uninstaller generation (`write_stripped_uninstaller`) omits payload bytes while preserving V3 section armoring and the pre-signed `TCI_SFX_V3_UNINST` Ed25519 signature.

### 4. Handle-Verified Filesystem, Archive Bomb & Reparse-Point Defenses (`safe_fs.rs` / `extractor.rs` / `uninstaller.rs`)
- Archive entries are normalized and checked with `sanitize_archive_entry_path` (rejects `..`, drive prefixes, null bytes, UNC paths, paths > 1024 chars, and Windows reserved device names).
- Streaming decompression enforces hard limits: `MAX_SINGLE_FILE_BYTES` (4 GB), `MAX_TOTAL_EXTRACTED_BYTES` (16 GB), and `MAX_FILE_COUNT` (50,000 files).
- `safe_fs.rs` validates ancestor directories and opens handles with `FILE_FLAG_OPEN_REPARSE_POINT` + `GetFinalPathNameByHandleW` containment checks and `SetFileInformationByHandle(FileDispositionInfo)` deletion to prevent NTFS junction and TOCTOU escapes during uninstallation, upgrade cleanup, and hook execution.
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

Contributors and CI can run repository security, UI parity, secret-hygiene, and diff audits locally:

```bash
npm run orchestrate:audit
npm run orchestrate:audit:ui
npm run orchestrate:audit:diff
```
