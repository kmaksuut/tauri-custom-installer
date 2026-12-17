# Security Policy & Architecture Invariants

Security is foundational to `tauri-custom-installer` because installers routinely handle filesystem extraction, Windows Registry entries, certificate stores, and elevated setup flows.

## Supported Versions & Security Advisories

Only the latest release (`>= 0.4.0` / `master`) receives active security patches and orchestrator audits. Earlier versions have known security issues or miss `0.4.0` fail-closed hardening and should not be used in production:

| Version | Status | Known Advisories & Remediation |
| --- | --- | --- |
| **`>= 0.4.0` (latest)** | ✅ **Supported** | Mandatory release Ed25519 pinning (`build.rs`), unconditional V1/V2 rejection, `TCI_RUNTIME_PATH` pin check, opt-in SFX V4 Hybrid PQ signing (Ed25519 + FIPS 204 ML-DSA-65 with downgrade protection), unified LIFO `InstallTransaction` rollback, debug-only `TCI_DRY_RUN`, `.tci` sanitizer & vendor-namespace registry hook allow-list, zero production `unwrap()`/`expect()`, narrowed CSP/capabilities, pure-Node ZIP (0 npm advisories), SLSA provenance + OIDC-only publishing, and `cargo-fuzz` targets. |
| **`0.3.3`–`0.3.4`** | ⚠️ **Upgrade recommended** | Contains `TCI-01`–`TCI-07` & CodeQL fixes, but lacks mandatory release pinning, `TCI_RUNTIME_PATH` pin validation, debug-only `TCI_DRY_RUN` gating, SFX V4 Hybrid PQ, `.tci` sanitizer, and narrowed hook/CSP/capabilities. |
| **`0.3.1`–`0.3.2`** | ⚠️ **Upgrade recommended** | Contains `TCI-01`–`TCI-07` fixes; lacks `0.3.3` CodeQL/CLI fixes and `0.4.0` hardening. |
| **`0.3.0`** | ❌ **Unsupported — Upgrade to `>= 0.4.0`** | Affected by `TCI-01` (elevated cleanup worker `%TEMP%` race), `TCI-02` (`rundll32.exe` binary planting), `TCI-03` (unpinned CLI runtime by default), `TCI-04` (extractor/hook TOCTOU), `TCI-05` (PID-reuse termination race), `TCI-06` (updater `latest.json` SHA-256 in `signature`), plus `zip 2.6.1` and `cross-spawn 7.0.6`. |
| **`< 0.3.0` (`0.2.0`, `0.2.1`)** | ❌ **Unsupported — Upgrade to `>= 0.4.0`** | Affected by all `0.3.0` advisories plus missing SFX V3/V4 signing, missing ownership-verified uninstall/transactional rollback, and `script-src 'unsafe-inline'` CSP. |

## Architectural Security Controls

### 1. Authoritative Manifest Trust Boundary (`TCI-01`, `TCI-05`)
- Security-sensitive fields (`app_name`, `app_id`, `executable_name`, `hooks`, `certificates`, `url_schemes`, `file_associations`, `add_to_path`, `uncompressed_size_bytes`) are read directly by `packages/core` via `get_authoritative_manifest()` from the embedded SFX footer manifest or compiled-in Rust configuration.
- Release builds (`#[cfg(not(debug_assertions))]`) disable external `TCI_MANIFEST_PATH`, cwd config, and external payload file fallbacks, and fail closed if no authoritative manifest is present.
- Untrusted IPC payloads originating from WebView JavaScript cannot alter target registry keys, executable launch targets (`launch_installed_app`), process termination scopes (`kill_running`), or hook actions.

### 2. Native OS Integration (Runtime) & Safe CLI Execution (`TCI-12`)
- Windows Desktop/Start Menu shortcuts (`IShellLinkW`), native folder pickers (`IFileOpenDialog`), UAC relaunch (`ShellExecuteW("runas")`), external HTTP/HTTPS URL opening (`ShellExecuteW("open")` via `validate_external_url`), and certificate store installation (`CertOpenStore` / `CertAddEncodedCertificateToStore`) execute directly through native Win32 COM, Shell, and CryptoAPI bindings.
- `packages/core` never spawns `powershell.exe`, `cmd.exe`, `wscript.exe`, `certutil.exe`, or `rundll32.exe` to execute installation steps.
- CLI execution helpers (`packages/cli/src/utils/exec.ts`) resolve native `.exe` binaries directly with `shell: false`, use `cmd.exe` only for `.cmd`/`.bat` shims with metacharacter escaping, and automatically redact `/p <secret>` arguments before surfacing subprocess errors.

### 3. SFX V3 Ed25519 & V4 Hybrid Post-Quantum Integrity (`footer.rs` / `sfx.ts`)
- Payload streams are checksummed with SHA-256 and verified before extraction via zero-copy bounded `SectionReader`.
- **Mandatory Release Signing & Unconditional V1/V2 Rejection**: `packages/core/build.rs` fails closed on release builds missing a valid `TCI_TRUSTED_PUBKEY_HEX`, and `enforce_footer_policy` unconditionally rejects unsigned V1/V2 packages in both debug and release builds. `tci build` requires an Ed25519 key in release builds and validates any `TCI_RUNTIME_PATH` binary's embedded 97-byte `TCI_RUNTIME_PIN_RECORD` (`TCI_RTPIN_V2`).
- **SFX V3 (Ed25519)** binds `runtime_sha256`, `ui_sha256`, `payload_sha256`, `manifest_sha256`, and contiguous section offsets/sizes under `TCI_SFX_V3_SETUP` / `TCI_SFX_V3_UNINST`.
- **SFX V4 Hybrid Post-Quantum (Ed25519 + FIPS 204 ML-DSA-65)**: Fixed 216-byte `TCI_SFX_V4` footer + bounded `<= 16 KB` `TCI_SIG4` TLV signature block carrying both `SIG_ALG_ED25519 (1)` and `SIG_ALG_ML_DSA_65 (2)` (`ml-dsa 0.1.3` pure Rust, `@noble/post-quantum 0.8.0` in CLI). Verification uses strict **AND** semantics (both signatures must verify over the same canonical `TCI_SFX_V4_SETUP` / `TCI_SFX_V4_UNINST` transcript). Setting `TCI_TRUSTED_PQ_PUBKEY_SHA256` and `TCI_REQUIRE_HYBRID=1` rejects classical-only V3 downgrades.
- **Stripped Uninstaller**: `write_stripped_uninstaller` omits payload bytes while preserving V3 CTR armoring and both V3 or V4 Hybrid uninstaller signatures.
- **Armoring vs. Encryption**: SHA-256 CTR armoring (`transform_armor_bytes` / `transform_armor_v3_bytes`) is an obfuscation/packaging layer rather than confidentiality encryption; never embed secrets, API keys, or private credentials inside installer UI bundles or manifests.

### 4. Handle-Verified Filesystem, Cleanup Worker, Panic-Free Parsing & Process Defenses (`safe_fs.rs` / `extractor.rs` / `uninstaller.rs` / `process.rs`)
- Archive entries are normalized and checked with `sanitize_archive_entry_path` (rejects `..`, drive prefixes, null bytes, ASCII control chars, trailing dots/spaces such as `.tci.`, UNC paths, paths > 1024 chars, Windows reserved device names, `.tci-backup`, `.tci-tx-backup`, and `.tci/*` metadata paths while permitting staged `.tci/certs/<file>`), and both TAR+Zstd and ZIP extractors reject duplicate/case-colliding entry paths (`seen_files_lower`).
- `packages/core` enforces `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]` so untrusted input cannot trigger `panic = "abort"` crashes in production; `packages/core/fuzz/` provides 4 `cargo-fuzz` targets (`fuzz_footer_and_sigblock`, `fuzz_path_sanitizer`, `fuzz_cert_parser`, `fuzz_archive_extractor`).
- Streaming decompression enforces hard limits: `MAX_SINGLE_FILE_BYTES` (4 GB), `MAX_TOTAL_EXTRACTED_BYTES` (16 GB), `MAX_FILE_COUNT` (50,000 files), and `MAX_COMPRESSION_RATIO` (1000x for ZIP entries >= 1 MB).
- `safe_fs.rs` enforces handle-verified containment across directory creation (`safe_create_dir_all`), file creation/reading (`safe_create_file`, `safe_open_read`), backup tree deletion (`safe_remove_dir_tree`), executable launch locking (`lock_verified_executable` holding `FILE_SHARE_READ` without write/delete share), and deletion (`safe_remove_file`, `safe_remove_empty_dir` via `SetFileInformationByHandle(FileDispositionInfo)`).
- Elevated cleanup workers (`spawn_cleanup_worker`) and elevated transaction fallback backup directories (`%ProgramData%\tci-tx-backup`) are created inside restricted-DACL directories (`create_restricted_directory` under `%ProgramData%` when elevated) with exclusive creation and `lock_verified_executable` protection before `CreateProcessW`.
- `process.rs` (`close_running_app_processes_strict`) retains verified process handles (`PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE`) and re-verifies image paths + `GetProcessTimes` creation timestamps immediately prior to `TerminateProcess` to prevent PID-reuse termination races.
- `uninstaller.rs` (`resolve_authoritative_uninstall_dir`) enforces `.tci/manifest.json` + `app_id` + executable ownership verification (`verify_dir_ownership`) and fails closed (`UNVERIFIED_TARGET`) when ownership cannot be proven.

### 5. Full-Lifecycle Transaction Journal & Scope-Aware Registry (`transaction.rs` / `registry.rs`)
- `InstallTransaction` and `StagedExtraction` wrap pre-install hooks, extraction, atomic manifest writing (`atomic_write_file`), shortcuts, Windows Registry mutations, certificate enrollment, uninstaller writing, and post-install hooks in one unified LIFO rollback journal using handle-verified backup/restore primitives, surfacing any partial failures via `RollbackReport` / `ROLLBACK_INCOMPLETE`.
- Registry mutations capture pre-existing `.ext` defaults, URL scheme handlers, and `Run` values into `RegistrySnapshot` and stamp `TciOwnerAppId` ownership markers so uninstall and upgrade cleanup restore prior handlers and stay isolated to the installed hive (`perUser` vs `perMachine`).
- `TCI_DRY_RUN=1` sandbox routing (`HKCU\Software\tci-sandbox\...`, certificate no-op, elevation skip) is gated behind `#[cfg(debug_assertions)]` and always disabled in release builds.

### 6. Mandatory Certificate Pinning, Vendor-Scoped Hooks & Minimal CSP/Capabilities (`certs.rs` / `commands.rs` / `lib.rs`)
- Bundled X.509 certificate installation requires a pinned 64-character SHA-256 thumbprint (`MISSING_THUMBPRINT` if omitted), enforces store/scope allow-lists (`Root`, `TrustedPublisher`, `CA`, `My`), requires `allowRootCa: true` for the `Root` store, and tracks `InstalledCertificateEntry` for optional removal on uninstall (`removeOnUninstall`).
- Declarative hooks support `onError: "required" | "bestEffort"`, check `RunBundledExe` exit codes (`expectedExitCodes`), and enforce vendor-namespace `is_allowed_hook_registry_key` rules blocking `Microsoft`, `Classes\*\shell\open\command`, `Policies`, `Clients`, `Wow6432Node` root, `ODBC`, `Khronos`, and `tci-sandbox`.
- Release CSP blocks `script-src 'unsafe-inline'` and `'wasm-unsafe-eval'`, setting `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `frame-src 'none'`, and `form-action 'none'`; Tauri capabilities avoid `core:default` in favor of explicit `core:event:allow-listen` / `allow-unlisten` and `core:window` permissions; Rust IPC validates payload length and element-count bounds (`validate_install_options_bounds`).
- CLI secret hygiene (`validatePrivateKeyFileHygiene`) rejects symlinks, non-regular files, and git-tracked signing keys/seeds (`*.key.pem`, `*.seed.hex`).

## Threat Models, Hybrid Cryptography & Key Lifecycle

### Installer Threat Model
- **Trust Boundary**: Signed SFX V3/V4 binary payload, embedded `AppManifest`, and compiled-in runtime trust pins (`TCI_RTPIN_V2`) form the trusted computing base. The WebView UI (`tci://` custom protocol) is treated as untrusted input at the IPC boundary (`get_authoritative_manifest()`, `validate_install_options_bounds()`).
- **In-Scope Threats**: Tampered or unsigned SFX footers, V1/V2/V3 downgrade attempts under `TCI_REQUIRE_HYBRID=1`, archive traversal (`..`, trailing dots/spaces, NTFS junctions/symlinks, ADS, case collisions, ZIP/TAR bombs), `%TEMP%` directory-squatting during elevated install/uninstall, PID-reuse races during running-app termination, arbitrary registry key overwrites via hooks, and untrusted IPC target/executable paths.
- **Out-of-Scope Threats**: Local administrator malware already running with SYSTEM privileges, compromised developer build workstations holding plaintext private signing keys, and third-party side effects performed by custom `RunBundledExe` payloads outside `target_dir`.

### Uninstaller Threat Model
- **Trust Boundary**: Only directories passing `verify_dir_ownership` (`.tci/manifest.json` present, matching `app_id` and expected executable name, outside dangerous OS roots) may be modified or cleaned up (`UNVERIFIED_TARGET` fails closed).
- **Cleanup Worker Safety**: Because `uninstall.exe` cannot delete itself while executing, `spawn_cleanup_worker` emits a stripped helper binary inside an ACL-restricted `create_restricted_directory` (`%ProgramData%\tci-cleanup` when elevated), locks it via `lock_verified_executable`, verifies stripped uninstaller footer domain (`TCI_SFX_V3_UNINST` / `TCI_SFX_V4_UNINST`), and removes only TCI-owned artifacts + empty directories.

### Hybrid Cryptographic Security Model (SFX V4)
- **Strict `AND` Policy**: SFX V4 carries both `SIG_ALG_ED25519 (1)` and `SIG_ALG_ML_DSA_65 (2)` (FIPS 204) in a bounded `<= 16 KB` `TCI_SIG4` TLV block signing the exact same canonical transcript (`TCI_SFX_V4_SETUP` or `TCI_SFX_V4_UNINST`). Failure, omission, duplication, or pin mismatch of **either** signature causes immediate rejection.
- **Compromise Impact**:
  - If **only Ed25519** is broken (e.g., future cryptographically relevant quantum computer), forgery still fails because ML-DSA-65 verification and `TCI_TRUSTED_PQ_PUBKEY_SHA256` pin checks remain mandatory under `TCI_REQUIRE_HYBRID=1`.
  - If **only ML-DSA-65** is broken or an unexpected mathematical flaw is found, Ed25519 + `TCI_TRUSTED_PUBKEY_HEX` still prevents forgery.
  - Compromise of the **publisher's private signing keys** (both keys or classic key when hybrid is off) requires immediate key revocation and rebuilding pinned runtimes.

### Key Separation, Rotation & Revocation
1. **Environment Separation**: Never reuse production `*.seed.hex` / `*.key.pem` keys for local dev or CI PR tests. Separate keys per environment (`dev`, `staging`, `production`) and store production signing seeds in hardware-backed/offline custody (HSM, offline YubiKey/smartcard, or cloud KMS).
2. **Key Rotation & Trust-Anchor Migration**:
   - Generate a new hybrid keypair (`tci cert keygen --hybrid`) and verify its pinned public key (`TCI_TRUSTED_PUBKEY_HEX`, `TCI_TRUSTED_PQ_PUBKEY_SHA256`).
   - Ship a bridge installer signed/pinned or chained via normal application auto-update over TLS (Authenticode signed) carrying the updated `tci-runtime` pinned to the new key; subsequent SFX packages use the new keypair.
3. **Compromised-Key Revocation**:
   - Immediately remove the compromised signing key from release pipelines, rotate GitHub repository secrets/variables (`TCI_TRUSTED_PUBKEY_HEX`, `TCI_TRUSTED_PQ_PUBKEY_SHA256`), revoke the associated Authenticode certificate with the CA if affected, publish a GitHub Security Advisory, and ship an updated release pinned solely to the new trust anchor.

### Rollback Guarantees & Limitations
- **Guaranteed Reversible Within Transaction**: Newly extracted files and directories, overwritten existing files inside `target_dir` or backed-up external `.lnk` shortcuts, Windows Registry `FileAssociations`/`UrlSchemes`/`Run` snapshots, declarative `WriteRegistry` hooks, and TCI-enrolled certificates (`added_by_tci == true`).
- **Explicit Incomplete-Rollback Reporting**: If any restore or cleanup step fails during abort, `InstallTransaction::rollback()` returns a non-empty `RollbackReport` surfaced to the UI and CLI as `ROLLBACK_INCOMPLETE`.
- **Known Limitations**: Arbitrary external side effects executed by `RunBundledExe` third-party binaries, or abrupt OS power loss mid-write without transaction replay on next boot, cannot be automatically undone beyond filesystem/registry journal cleanup.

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
bun audit --audit-level=moderate
```

## License

This project is licensed under the [MIT License](./LICENSE).
