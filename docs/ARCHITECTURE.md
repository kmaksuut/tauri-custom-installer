# Architecture Overview

`tauri-custom-installer` separates untrusted frontend presentation from a security-hardened native Rust core and a Node/TypeScript packaging CLI.

## Monorepo Component Map

```text
tauri-custom-installer/
├── packages/
│   ├── core/        # Rust engine: SFX V3/V4 Hybrid footer, safe_fs, extractor, transaction, Win32 COM/CryptoAPI/DWM, registry, hooks, tci://, fuzz/
│   ├── runtime/     # Prebuilt Tauri v2 SFX stub executable (tci-runtime.exe)
│   ├── client/      # TypeScript SDK (InstallerApi, createInstallerStore, Mock driver, framework adapters)
│   └── cli/         # CLI toolkit (tci init, dev, build, cert, winget, upgrade, clean, check)
├── templates/       # Official starter UIs: react, nebula-3d, svelte, vue, vanilla
├── scripts/         # orchestrate.mjs (clean, sync, audit, audit:ui, audit:diff, verify)
└── docs/            # Architecture, Integration, CI/CD, Registry specs
```

## Single-File SFX Binary Layout (`TCI_SFX_V3` & Post-Quantum Hybrid `TCI_SFX_V4`)

A compiled `-Setup.exe` installer contains every asset in a single portable PE executable (unsigned `V1`/`V2` layouts are unconditionally rejected by `enforce_footer_policy`):

```text
+---------------------------------------------------------------------------------------------------+
| tci-runtime.exe (Prebuilt Tauri v2 Native Stub with 97-byte TCI_RUNTIME_PIN_RECORD V2)            |
+---------------------------------------------------------------------------------------------------+
| ui.zip (Compiled HTML/JS/CSS bundle — V3/V4: SHA-256 CTR armored)                                 |
+---------------------------------------------------------------------------------------------------+
| payload (.tar.zst or .zip — Compressed Application Files)                                         |
+---------------------------------------------------------------------------------------------------+
| manifest.json (Authoritative AppManifest — V3/V4: SHA-256 CTR armored)                            |
+---------------------------------------------------------------------------------------------------+
| [V4 only] sigblock ("TCI_SIG4" TLV <= 16 KB: Ed25519 + FIPS 204 ML-DSA-65 pubkeys & signatures)   |
+---------------------------------------------------------------------------------------------------+
| TciFooter (216-byte V4 "TCI_SFX_V4..." or 360-byte V3 "TCI_SFX_V3...")                            |
+---------------------------------------------------------------------------------------------------+
| [Optional] Authenticode PKCS#7 WIN_CERTIFICATE Signature Trailer                                  |
+---------------------------------------------------------------------------------------------------+
```

### Key Runtime Design Details

1. **O(1) Streaming Memory Footprint**: `SectionReader` (`packages/core/src/footer.rs`) opens a bounded window directly over the payload offset inside the running `.exe`, streaming multi-gigabyte archives without reading the entire payload into RAM.
2. **Mandatory Release Signing (`V3` Ed25519) & Opt-In Hybrid Post-Quantum (`V4` Ed25519 + ML-DSA-65)**: `tci cert keygen` creates an Ed25519 keypair, and `tci cert keygen --hybrid` additionally generates a 32-byte FIPS 204 ML-DSA-65 seed. Release builds (`packages/core/build.rs`) fail closed without `TCI_TRUSTED_PUBKEY_HEX`. Setting `TCI_TRUSTED_PQ_PUBKEY_SHA256` and `TCI_REQUIRE_HYBRID=1` compiles a 97-byte `TCI_RTPIN_V2` record rejecting classical-only V3 downgrades and enforcing strict **AND** verification (`verify_strict` for Ed25519 AND RustCrypto `MlDsa65::verify` over canonical `TCI_SFX_V4_SETUP` / `TCI_SFX_V4_UNINST` transcripts). *(Note: SHA-256 CTR armoring is an obfuscation layer, not confidentiality encryption.)*
3. **Authenticode Coexistence & Canonical Runtime Hashing**: `compute_runtime_sha256` zeros PE `CheckSum` and `IMAGE_DIRECTORY_ENTRY_SECURITY` (`DataDirectory[4]`) so post-packaging Authenticode signatures remain valid, while `verify_pe_trailer_integrity` rejects non-Authenticode trailing slack bytes or misaligned certificate tables.
4. **Zero-Payload Signed Uninstaller (`uninstall.exe`)**: On installation completion, `write_stripped_uninstaller` emits `<install_dir>\uninstall.exe` via exclusive `create_new(true)` (`FILE_FLAG_OPEN_REPARSE_POINT`) with cleaned unsigned PE Authenticode headers, without the payload section, while retaining V3 CTR armor and both V3 or V4 Hybrid `*_UNINST` signatures.
5. **Custom `tci://` Protocol, Elevated WebView2 Isolation & Minimal Capabilities (`packages/core/src/lib.rs`, `capabilities/default.json`)**: Serves UI bundle assets directly from the verified `ui.zip` buffer with `percent_decode_path` + `sanitize_archive_entry_path` guards, strict CSP (`script-src 'self' tci: http://tci.localhost`, zero `'unsafe-inline'` or `'wasm-unsafe-eval'`), explicit event/window capabilities (no `core:default`), `/DEPENDENTLOADFLAG:0x800` + `SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)` + `SetDllDirectoryW("")` DLL search-order hardening, isolated admin-only `WEBVIEW2_USER_DATA_FOLDER` when elevated, and Explorer-token de-elevation (`CreateProcessWithTokenW`) for launched apps, external URLs, and folder pickers.

## Native Windows Integrations & Security Defenses (`packages/core`)

- **Handle-Verified Filesystem (`safe_fs.rs`)**: Enforces handle-relative containment, `nNumberOfLinks == 1` hardlink rejection, and non-truncating `CREATE_NEW` replacement across directory creation (`safe_create_dir_all`), file creation/reading (`safe_create_file`, `safe_open_read`), executable launch locking (`lock_verified_executable` holding `FILE_SHARE_READ` without write/delete sharing), restricted-DACL directory creation (`create_restricted_directory`), atomic handle-based `FileRenameInfo` writes (`atomic_write_file`), and deletion (`safe_remove_file`, `safe_remove_empty_dir`, `safe_remove_dir_self`) with bounded Defender/AV-lock retries.
- **COM & Shell (`shortcuts.rs`, `commands.rs`)**: `IShellLinkW` + `IPropertyStore` shortcuts with explicit AppUserModelID (`AUMID`), `IFileOpenDialog` directory selection (automatically de-elevated via `--pick-folder-pipe` when running as Admin), UAC relaunch (`ShellExecuteW("runas")`), and validated external HTTP/HTTPS URL opening (de-elevated via Explorer when elevated, or `ShellExecuteW("open")` via `validate_external_url`, zero `rundll32.exe` / `cmd.exe` / `powershell.exe` shell-outs).
- **CryptoAPI (`certs.rs`)**: DER/PEM parsing, allow-listed store names (`Root`, `TrustedPublisher`, `CA`, `My`), mandatory 64-char SHA-256 thumbprint pinning (`MISSING_THUMBPRINT`), opt-in Cargo feature `root-ca-install` (disabled by default) + `allowRootCa` manifest flag for `Root`, handle-verified reads (`safe_open_read`), and direct `CertOpenStore` + `CertAddEncodedCertificateToStore` with optional removal on uninstall (`removeOnUninstall`).
- **Process Control (`process.rs`)**: Fail-closed directory-scoped Win32 process enumeration that retains opened process handles (`PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE`) and re-verifies image paths + `GetProcessTimes` creation timestamps immediately prior to `TerminateProcess` to eliminate PID-reuse races.
- **Registry & Hooks (`registry.rs`, `commands.rs`)**: Add/Remove Programs (`Uninstall`), `App Paths`, strict RFC 3986 validated URL protocols (blocking reserved/Windows `ms-*` schemes), validated file associations, `Run` autostart, `PATH` updates, `TciOwnerAppId` ownership handoff & HKCU/HKLM shadowing cleanup, `RegistrySnapshot` pre-mutation restoration, and vendor-namespace allow-listed declarative hooks (`WriteRegistry`, `CopyFile`, `RunBundledExe`, `InstallCertificate`) with `onError: "required" | "bestEffort"`. `TCI_DRY_RUN=1` is gated behind `#[cfg(debug_assertions)]` (redirects registry writes to `HKCU\Software\tci-sandbox\...` in debug/sandbox builds; completely ignored in release binaries).
- **Unified LIFO Transaction, Native Window & Ownership-Verified Uninstall (`transaction.rs`, `window.rs`, `extractor.rs`, `uninstaller.rs`)**: `InstallTransaction` wraps pre/post hooks, extraction, backups/restores, shortcuts, registry snapshots, and certificates in one LIFO rollback journal. `window.rs` removes Windows 11's 1px DWM border by default (`ui.window.frame`). Uninstallation verifies `.tci/manifest.json` + `app_id` + executable ownership (`verify_dir_ownership`, failing closed with `UNVERIFIED_TARGET`), bounds shortcuts/certs/schemes/associations against the signed `AppManifest` embedded in `uninstall.exe`, purges user data via `safe_remove_dir_tree`, and executes elevated self-cleanup workers from restricted-DACL directories (`%ProgramData%\tci-cleanup`) with `lock_verified_executable`.
- **Fuzzing (`packages/core/fuzz/`)**: Standalone `cargo-fuzz` harness with 5 targets (`fuzz_footer_and_sigblock`, `fuzz_path_sanitizer`, `fuzz_cert_parser`, `fuzz_archive_extractor`, `fuzz_manifest_parser`).
