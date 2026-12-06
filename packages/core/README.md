# tauri-custom-installer-core

Rust native core engine (`packages/core`) powering Windows Self-Extracting (SFX V1/V2/V3) installers, handle-verified transactionally safe extraction, Win32 COM shortcuts, CryptoAPI certificate lifecycle, Windows Registry ARP integration, and the strict-CSP `tci://` custom protocol handler for Tauri v2.

## Core Modules

| Module | Responsibility |
| --- | --- |
| `build.rs` | Compile-time validation of `TCI_TRUSTED_PUBKEY_HEX` (64 hex chars) and `TCI_REQUIRE_PINNED_V3=1` publisher pinning policy |
| `lib.rs` | `tci://` custom protocol asset serving (`percent_decode_path`, `sanitize_archive_entry_path`, strict CSP without `script-src 'unsafe-inline'`), CLI arg parser (`/S`, `/P`, `/D=`, `--uninstall`, `/ALLUSERS`, `/CURRENTUSER`, `/LOG=`, `/LANG=`) |
| `footer.rs` | 360-byte `TCI_SFX_V3` Ed25519-signed footer & legacy 136-byte `TCI_SFX_V1`/`TCI_SFX_V2` parser, Authenticode-tolerant trailer scanner, canonical contiguous bounds validation, zero-copy `SectionReader`, SHA-256 CTR armoring, and stripped `uninstall.exe` generator |
| `safe_fs.rs` | Handle-verified reparse/TOCTOU primitives: `has_reparse_ancestor`, `verify_path_contained_no_reparse`, `safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`, `safe_remove_file`, `safe_remove_empty_dir`, `atomic_write_file` |
| `extractor.rs` | Streaming `.tar.zst` & `.zip` decompression (`StagedExtraction`), Zip-Slip/ADS/reserved-device path sanitization (`sanitize_archive_entry_path`), archive bomb guards (`MAX_SINGLE_FILE_BYTES` = 4 GB, `MAX_TOTAL_EXTRACTED_BYTES` = 16 GB, `MAX_FILE_COUNT` = 50,000), and debug-only external fallbacks |
| `transaction.rs` | Full-lifecycle `InstallTransaction` rollback journal covering extracted files, shortcuts, registry snapshots, enrolled certificates, and auxiliary files |
| `disk.rs` | Drive free-space checks (`GetDiskFreeSpaceExW`), writability probing, and dangerous system path deny-list (`Windows`, `System32`, drive roots, etc.) |
| `shortcuts.rs` | Zero-shell-out Win32 COM `IShellLinkW` shortcut creation, `IPropertyStore` AppUserModelID (`AUMID`) assignment, and `IFileOpenDialog` native folder selection |
| `registry.rs` | Scope-aware Windows Uninstall (ARP), `App Paths`, custom URL schemes, file associations, `Run` autostart, `PATH` updates, `TciOwnerAppId` ownership markers, `RegistrySnapshot` pre-mutation restoration, and `TCI_DRY_RUN=1` sandbox (`HKCU\Software\tci-sandbox\...`) |
| `certs.rs` | Native Win32 CryptoAPI (`CertOpenStore`, `CertAddEncodedCertificateToStore`) certificate enrollment & uninstall removal (`removeOnUninstall`), DER/PEM parsing, store allow-lists (`Root`, `TrustedPublisher`, `CA`, `My`), mandatory SHA-256 thumbprint pinning (`MISSING_THUMBPRINT`), `allowRootCa` opt-in, handle-verified reads, and dry-run safety |
| `process.rs` | Fail-closed directory-scoped Win32 process enumeration retaining opened process handles and re-verifying image paths + `GetProcessTimes` creation timestamps immediately prior to `TerminateProcess` (eliminating PID-reuse races) |
| `uninstaller.rs` | Ownership-verified uninstall directory resolution (`verify_dir_ownership`, failing closed with `UNVERIFIED_TARGET`), handle-safe removal, optional user-data purge, and ACL-restricted elevated cleanup worker (`%ProgramData%\tci-cleanup` + `lock_verified_executable`) |
| `commands.rs` | Tauri IPC commands enforcing `get_authoritative_manifest()`, pre-flight `ELEVATION_REQUIRED` + Win32 `ShellExecuteW("runas")`, validated `ShellExecuteW("open")` URL launch (`validate_external_url`), and allow-listed declarative hooks (`onError: "required" | "bestEffort"`) |
| `models.rs` | Backward-compatible (`#[serde(default)]`) Serde models for `AppManifest`, `InstallManifest`, `DeclarativeHooks`, `HookAction`, `CertificateConfig`, progress events, and validation responses |

## Binary SFX Layout (V3 Ed25519 Signed & Legacy V1/V2)

```text
[ tci-runtime.exe stub ]
[ ui.zip ]                     (V2/V3: SHA-256 CTR armored)
[ payload (.tar.zst / .zip) ]
[ manifest.json ]              (V2/V3: SHA-256 CTR armored)
[ 360-byte TciFooter V3 ]      ("TCI_SFX_V3..." — or legacy 136-byte V1/V2)
[ optional PE Authenticode WIN_CERTIFICATE trailer ]
```

- **Authenticode Coexistence**: `read_footer_from_path` scans backwards across trailing Authenticode signatures without losing footer integrity.
- **Zero-Payload Signed Uninstaller (`uninstall.exe`)**: `write_stripped_uninstaller` writes `<install_dir>\uninstall.exe` without payload bytes while retaining V3 CTR armoring and the pre-signed `TCI_SFX_V3_UNINST` Ed25519 signature.
- **Armoring vs. Encryption**: SHA-256 CTR armoring is an obfuscation/packaging transform, not confidentiality encryption.

## Security Invariants

1. **Authoritative Manifest**: Security-critical fields come exclusively from the verified `AppManifest` read by Rust—never from untrusted frontend IPC payloads. Release builds fail closed if no authoritative manifest is present.
2. **Zero Shell-Out OS Integration**: No PowerShell, `cmd.exe`, VBScript, `certutil.exe`, or `rundll32.exe` subprocesses are spawned for shortcuts, folder dialogs, URLs, UAC relaunch, or certificate store imports.
3. **Handle-Verified Filesystem & Process Safety**: Enforces `safe_fs` handle-relative checks, reparse-point rejection, `lock_verified_executable` across `CreateProcessW`, and handle-retained `GetProcessTimes` re-verification before `TerminateProcess`.
4. **Dry-Run Isolation (`TCI_DRY_RUN=1`)**: Registry writes redirect to `HKCU\Software\tci-sandbox\...` and Win32 CryptoAPI store imports become validated no-ops after format/thumbprint checks pass.

## Testing & Auditing

```bash
cargo test --package tauri-custom-installer-core
cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings
cargo audit
```

## License

[MIT](../../LICENSE) © kmaksuut & Tauri Custom Installer Contributors
