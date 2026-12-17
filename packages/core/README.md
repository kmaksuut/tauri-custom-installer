# tauri-custom-installer-core

Rust native core engine (`packages/core`) powering Windows Self-Extracting (SFX V3 Ed25519 & V4 Hybrid Post-Quantum Ed25519 + FIPS 204 ML-DSA-65) installers, handle-verified transactionally safe extraction, Win32 COM shortcuts & DWM borderless windows, CryptoAPI certificate lifecycle, Windows Registry ARP integration, and the strict-CSP `tci://` custom protocol handler for Tauri v2.

## Core Modules

| Module | Responsibility |
| --- | --- |
| `build.rs` | Compile-time validation of `TCI_TRUSTED_PUBKEY_HEX`, `TCI_REQUIRE_PINNED_V3=1`, `TCI_TRUSTED_PQ_PUBKEY_SHA256`, and `TCI_REQUIRE_HYBRID=1` emitting the 97-byte `TCI_RUNTIME_PIN_RECORD` (`TCI_RTPIN_V2`); release builds fail closed without an Ed25519 pin |
| `lib.rs` | `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]`, `tci://` custom protocol (`percent_decode_path`, `sanitize_archive_entry_path`, strict CSP without `script-src 'unsafe-inline'` or `'wasm-unsafe-eval'`), CLI arg parser (`/S`, `/P`, `/D=`, `--uninstall`, `/ALLUSERS`, `/CURRENTUSER`, `/LOG=`, `/LANG=`) |
| `footer.rs` | 360-byte `TCI_SFX_V3` (Ed25519) & 216-byte `TCI_SFX_V4` + bounded `TCI_SIG4` TLV sigblock (`<= 16 KB`, Ed25519 **AND** FIPS 204 `ml-dsa` ML-DSA-65), `enforce_footer_policy` (unconditionally rejects V1/V2 and classical V3 downgrades when hybrid is pinned), Authenticode trailer scanner, canonical bounds validator, `SectionReader`, CTR armoring, and stripped `uninstall.exe` emitter |
| `safe_fs.rs` | Handle-verified reparse/TOCTOU primitives: `has_reparse_ancestor`, `verify_path_contained_no_reparse`, `safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`, `safe_remove_file`, `safe_remove_empty_dir`, `atomic_write_file` |
| `extractor.rs` | Streaming `.tar.zst` & `.zip` decompression (`StagedExtraction`), traversal/ADS/`.tci`/`.tci-backup` path sanitization (`sanitize_archive_entry_path`), archive bomb guards (`MAX_SINGLE_FILE_BYTES` = 4 GB, `MAX_TOTAL_EXTRACTED_BYTES` = 16 GB, `MAX_FILE_COUNT` = 50,000), and debug-only external fallbacks |
| `transaction.rs` | Unified LIFO `InstallTransaction` rollback journal covering pre/post hooks, overwritten-file backups, extracted files, shortcuts, registry snapshots, enrolled certificates, and uninstaller cleanup |
| `disk.rs` | Drive free-space checks (`GetDiskFreeSpaceExW`), writability probing, and dangerous system path deny-list (`Windows`, `System32`, drive roots, etc.) |
| `shortcuts.rs` | Zero-shell-out Win32 COM `IShellLinkW` shortcut creation, `IPropertyStore` AppUserModelID (`AUMID`) assignment, and `IFileOpenDialog` native folder selection |
| `window.rs` | Windows 11 DWM border removal (`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE`) by default unless `windowFrame: true`, plus `WM_SETICON` taskbar/window icon application |
| `registry.rs` | Scope-aware Windows Uninstall (ARP), `App Paths`, custom URL schemes, file associations, `Run` autostart, `PATH` updates, `TciOwnerAppId` ownership markers, `RegistrySnapshot` restoration, and `#[cfg(debug_assertions)]` `TCI_DRY_RUN=1` sandbox |
| `certs.rs` | Native Win32 CryptoAPI (`CertOpenStore`, `CertAddEncodedCertificateToStore`) certificate enrollment & uninstall removal (`removeOnUninstall`), DER/PEM parsing, store allow-lists (`Root`, `TrustedPublisher`, `CA`, `My`), mandatory SHA-256 thumbprint pinning (`MISSING_THUMBPRINT`), `allowRootCa` opt-in, handle-verified reads, and debug dry-run safety |
| `process.rs` | Fail-closed directory-scoped Win32 process enumeration retaining opened process handles and re-verifying image paths + `GetProcessTimes` creation timestamps immediately prior to `TerminateProcess` (`close_running_app_processes_strict`) |
| `uninstaller.rs` | Ownership-verified uninstall directory resolution (`verify_dir_ownership`, failing closed with `UNVERIFIED_TARGET`), handle-safe removal, optional user-data purge, and ACL-restricted elevated cleanup worker (`%ProgramData%\tci-cleanup` + `lock_verified_executable`) |
| `commands.rs` | Tauri IPC commands enforcing `get_authoritative_manifest()`, pre-flight `ELEVATION_REQUIRED` + Win32 `ShellExecuteW("runas")`, validated `ShellExecuteW("open")` URL launch (`validate_external_url`), and vendor-namespace `is_allowed_hook_registry_key` declarative hooks (`onError: "required" | "bestEffort"`) |
| `models.rs` | Backward-compatible (`#[serde(default)]`) Serde models for `AppManifest`, `InstallManifest`, `DeclarativeHooks`, `HookAction`, `CertificateConfig`, progress events, and validation responses |

## Binary SFX Layout (`V3` Ed25519 & `V4` Hybrid Ed25519 + ML-DSA-65)

```text
[ tci-runtime.exe stub (with 97-byte TCI_RUNTIME_PIN_RECORD V2) ]
[ ui.zip ]                     (V3/V4: SHA-256 CTR armored)
[ payload (.tar.zst / .zip) ]
[ manifest.json ]              (V3/V4: SHA-256 CTR armored)
[ V4 only: TCI_SIG4 sigblock ] (TLV <= 16 KB: Ed25519 + ML-DSA-65 pubkeys & setup/uninst sigs)
[ TciFooter V4 (216B) or V3 (360B) ]
[ optional PE Authenticode WIN_CERTIFICATE trailer ]
```

- **Authenticode Coexistence**: `read_footer_from_path` scans backwards across trailing Authenticode signatures without losing footer integrity.
- **Zero-Payload Signed Uninstaller (`uninstall.exe`)**: `write_stripped_uninstaller` writes `<install_dir>\uninstall.exe` without payload bytes while retaining V3 CTR armoring and V3 or V4 Hybrid `*_UNINST` signatures.
- **Armoring vs. Encryption**: SHA-256 CTR armoring is an obfuscation/packaging transform, not confidentiality encryption.

## Security Invariants

1. **Authoritative Manifest**: Security-critical fields come exclusively from the verified `AppManifest` read by Rust—never from untrusted frontend IPC payloads. Release builds fail closed if no authoritative manifest is present.
2. **Zero Shell-Out OS Integration**: No PowerShell, `cmd.exe`, VBScript, `certutil.exe`, or `rundll32.exe` subprocesses are spawned for shortcuts, folder dialogs, URLs, UAC relaunch, or certificate store imports.
3. **Handle-Verified Filesystem & Process Safety**: Enforces `safe_fs` handle-relative checks, reparse-point rejection, `lock_verified_executable` across `CreateProcessW`, and handle-retained `GetProcessTimes` re-verification before `TerminateProcess`.
4. **Dry-Run Isolation (`TCI_DRY_RUN=1`)**: Gated behind `#[cfg(debug_assertions)]` (ignored in release builds). In debug builds, registry writes redirect to `HKCU\Software\tci-sandbox\...` and Win32 CryptoAPI store imports become validated no-ops after format/thumbprint checks pass.

## Testing & Auditing

```bash
cargo test --package tauri-custom-installer-core
cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings
cargo audit
```

## License

[MIT](../../LICENSE) © kmaksuut & Tauri Custom Installer Contributors
