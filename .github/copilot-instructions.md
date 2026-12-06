# GitHub Copilot Instructions — Tauri Custom Installer

This repository builds custom web-based Tauri v2 installers packaged as Single-File SFX executables (`[tci-runtime.exe][ui.zip][payload][manifest][360-byte TciFooter V3 or legacy 136-byte V1/V2][optional Authenticode]`).

See [AGENTS.md](../AGENTS.md) and [llms-full.txt](../llms-full.txt) for the full contributor guide.

## Key Engineering Rules

- **Rust Core (`packages/core`)**:
  - Use `get_authoritative_manifest()` as the security trust boundary for installation, launch, process, certificate, and hook metadata; release builds fail closed.
  - Reject archive path traversal (`sanitize_archive_entry_path`), symlinks/junctions (`is_reparse_point`), and decompression bombs (`MAX_SINGLE_FILE_BYTES`, `MAX_TOTAL_EXTRACTED_BYTES`, `MAX_FILE_COUNT`).
  - Use `safe_fs` handle-verified primitives (`safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`, `safe_remove_file`) and handle-retained `GetProcessTimes` verification in `process.rs`.
  - Keep `InstallManifest` backward-compatible with older versions via `#[serde(default)]`.
  - Respect `TCI_DRY_RUN=1` registry sandboxing (`HKCU\Software\tci-sandbox\...`) and CryptoAPI dry-run no-op safety in `registry.rs`, `certs.rs`, and `commands.rs`.
  - Use Win32 COM (`shortcuts.rs`), `ShellExecuteW` (`commands.rs`), and CryptoAPI (`certs.rs`); never shell out to PowerShell, `cmd.exe`, VBScript, `certutil`, or `rundll32`.
  - Enforce strict CSP without `script-src 'unsafe-inline'` across `lib.rs`, `packages/runtime/tauri.conf.json`, and all template configs.
- **CLI & Client (`packages/cli`, `packages/client`)**:
  - Keep `packages/cli/scripts/bundle-assets.cjs` and `.npmignore` free of `node_modules/`, `target/`, `dist/`, `gen/`, `payload/`, and `.payload_staging/`.
  - Resolve CLI package paths via `getCliRootDir()` (`init.ts`) and Tauri CLI via `resolveTauriCliCommand()` (`exec.ts`).
  - Keep `packages/cli/bin/tci.js` invoking `createProgram().parse(process.argv)` and auto-pin SFX V3 Ed25519 builds (`TCI_TRUSTED_PUBKEY_HEX` + `TCI_REQUIRE_PINNED_V3=1`) unless `--allow-unpinned` is passed.
- **Verification**:
  - Run `npm run orchestrate`, `cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings`, `cargo audit`, and `bun audit --audit-level=high`.
