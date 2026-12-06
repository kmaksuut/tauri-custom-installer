# Architecture Overview

`tauri-custom-installer` separates untrusted frontend presentation from a security-hardened native Rust core and a Node/TypeScript packaging CLI.

## Monorepo Component Map

```text
tauri-custom-installer/
├── packages/
│   ├── core/        # Rust engine: SFX V1/V2/V3 footer, safe_fs, extractor, transaction, Win32 COM/CryptoAPI, registry, hooks, tci://
│   ├── runtime/     # Prebuilt Tauri v2 SFX stub executable (tci-runtime.exe)
│   ├── client/      # TypeScript SDK (InstallerApi, createInstallerStore, Mock driver, framework adapters)
│   └── cli/         # CLI toolkit (tci init, dev, build, cert, winget, upgrade, clean, check)
├── templates/       # Official starter UIs: react, futuristic-3d, svelte, vue, vanilla
├── scripts/         # orchestrate.mjs (clean, sync, audit, audit:ui, audit:diff, verify)
└── docs/            # Architecture, Integration, CI/CD, Registry specs
```

## Single-File SFX Binary Layout (`TCI_SFX_V1`, `TCI_SFX_V2` & `TCI_SFX_V3`)

A compiled `-Setup.exe` installer contains every asset in a single portable PE executable:

```text
+-------------------------------------------------------------------+
| tci-runtime.exe (Prebuilt Tauri v2 Native Stub)                   |
+-------------------------------------------------------------------+
| ui.zip (Compiled HTML/JS/CSS bundle — V2/V3: SHA-256 CTR armored) |
+-------------------------------------------------------------------+
| payload (.tar.zst or .zip — Compressed Application Files)         |
+-------------------------------------------------------------------+
| manifest.json (Authoritative AppManifest — V3: Ed25519 signed)    |
+-------------------------------------------------------------------+
| TciFooter (360-byte V3 "TCI_SFX_V3..." or 136-byte V1/V2 footer)  |
+-------------------------------------------------------------------+
| [Optional] Authenticode PKCS#7 WIN_CERTIFICATE Signature Trailer  |
+-------------------------------------------------------------------+
```

### Key Runtime Design Details

1. **O(1) Streaming Memory Footprint**: `SectionReader` (`packages/core/src/footer.rs`) opens a bounded window directly over the payload offset inside the running `.exe`, streaming multi-gigabyte archives without reading the entire payload into RAM.
2. **Release V3 Ed25519 Signed Manifest & Auto-Pinned Runtime (`footer.rs`, `packages/core/build.rs`)**: `tci cert keygen` creates an Ed25519 publisher keypair. When `ed25519PrivateKeyPath` / `TCI_SIGNING_PRIVATE_KEY` is configured during `tci build`, `TCI_TRUSTED_PUBKEY_HEX` and `TCI_REQUIRE_PINNED_V3=1` are validated at compile time by `packages/core/build.rs` and pinned into the compiled runtime, verifying both `TCI_SFX_V3_SETUP` and `TCI_SFX_V3_UNINST` transcripts over `runtime_sha256`, `ui_sha256`, `payload_sha256`, `manifest_sha256`, and canonical contiguous section offsets/sizes. *(Note: SHA-256 CTR armoring is an obfuscation layer, not confidentiality encryption.)*
3. **Authenticode Coexistence**: `read_footer_from_path` searches backwards across trailing signature padding so Authenticode signatures added after packaging never break footer discovery.
4. **Zero-Payload Signed Uninstaller (`uninstall.exe`)**: On installation completion, `write_stripped_uninstaller` emits `<install_dir>\uninstall.exe` via exclusive `create_new(true)` (`FILE_FLAG_OPEN_REPARSE_POINT`) without the payload section while retaining V3 CTR armor and the pre-signed `TCI_SFX_V3_UNINST` Ed25519 signature.
5. **Custom `tci://` Protocol (`packages/core/src/lib.rs`)**: Serves UI bundle assets directly from the verified `ui.zip` buffer with `percent_decode_path` + `sanitize_archive_entry_path` guards and strict CSP (`script-src 'self' 'wasm-unsafe-eval' tci: http://tci.localhost`, zero `'unsafe-inline'`).

## Native Windows Integrations & Security Defenses (`packages/core`)

- **Handle-Verified Filesystem (`safe_fs.rs`)**: Enforces handle-relative containment across directory creation (`safe_create_dir_all`), file creation/reading (`safe_create_file`, `safe_open_read`), executable launch locking (`lock_verified_executable` holding `FILE_SHARE_READ` without write/delete sharing), restricted-DACL directory creation (`create_restricted_directory`), atomic writes (`atomic_write_file`), and deletion (`safe_remove_file`, `safe_remove_empty_dir`).
- **COM & Shell (`shortcuts.rs`, `commands.rs`)**: `IShellLinkW` + `IPropertyStore` shortcuts with explicit AppUserModelID (`AUMID`), `IFileOpenDialog` directory selection, UAC relaunch (`ShellExecuteW("runas")`), and validated external HTTP/HTTPS URL opening (`ShellExecuteW("open")` via `validate_external_url`, zero `rundll32.exe` / `cmd.exe` / `powershell.exe` shell-outs).
- **CryptoAPI (`certs.rs`)**: DER/PEM parsing, allow-listed store names (`Root`, `TrustedPublisher`, `CA`, `My`), mandatory 64-char SHA-256 thumbprint pinning (`MISSING_THUMBPRINT`), `allowRootCa` opt-in for `Root`, handle-verified reads (`safe_open_read`), and direct `CertOpenStore` + `CertAddEncodedCertificateToStore` with optional removal on uninstall (`removeOnUninstall`).
- **Process Control (`process.rs`)**: Fail-closed directory-scoped Win32 process enumeration that retains opened process handles (`PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE`) and re-verifies image paths + `GetProcessTimes` creation timestamps immediately prior to `TerminateProcess` to eliminate PID-reuse races.
- **Registry & Hooks (`registry.rs`, `commands.rs`)**: Add/Remove Programs (`Uninstall`), `App Paths`, URL protocols, file associations, `Run` autostart, `PATH` updates, `TciOwnerAppId` ownership markers, `RegistrySnapshot` pre-mutation restoration, and allow-listed declarative hooks (`WriteRegistry`, `CopyFile`, `RunBundledExe`, `InstallCertificate`) with `onError: "required" | "bestEffort"`. `TCI_DRY_RUN=1` redirects registry writes to `HKCU\Software\tci-sandbox\...` and makes certificate imports validated no-ops.
- **Full-Lifecycle Transaction & Ownership-Verified Uninstall (`transaction.rs`, `extractor.rs`, `uninstaller.rs`)**: `InstallTransaction` rolls back extracted files, shortcuts, registry snapshots, enrolled certificates, and auxiliary artifacts on failure or cancellation. Uninstallation verifies `.tci/manifest.json` + `app_id` + executable ownership (`verify_dir_ownership`, failing closed with `UNVERIFIED_TARGET`) and executes elevated self-cleanup workers from restricted-DACL directories (`%ProgramData%\tci-cleanup`) with `lock_verified_executable`.
