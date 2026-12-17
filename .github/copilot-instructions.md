# GitHub Copilot Instructions — Tauri Custom Installer

This repository builds custom web-based Tauri v2 installers packaged as Single-File SFX executables (`[tci-runtime.exe][ui.zip][payload][manifest][optional V4 TCI_SIG4 sigblock][216B V4 or 360B V3 TciFooter][optional Authenticode]`).

See [AGENTS.md](../AGENTS.md) and [llms-full.txt](../llms-full.txt) for the full contributor guide.

## Key Engineering Rules

- **Rust Core (`packages/core`)**:
  - Keep `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]` in `lib.rs` and release fail-closed Ed25519/V4 Hybrid pinning (`build.rs`, `footer.rs`, unconditional V1/V2 rejection via `enforce_footer_policy`).
  - Use `get_authoritative_manifest()` as the security trust boundary for installation, launch, process, certificate, and hook metadata; release builds fail closed and gate `TCI_DRY_RUN` behind `#[cfg(debug_assertions)]`.
  - Reject archive path traversal, `.tci-backup`, `.tci-tx-backup`, and `.tci/*` metadata except `.tci/certs/<file>` (`sanitize_archive_entry_path`), symlinks/junctions (`is_reparse_point`), and decompression bombs (`MAX_SINGLE_FILE_BYTES`, `MAX_TOTAL_EXTRACTED_BYTES`, `MAX_FILE_COUNT`).
  - Use `safe_fs` handle-verified primitives, unified LIFO `InstallTransaction` backup/restore, and handle-retained `GetProcessTimes` verification (`close_running_app_processes_strict`).
  - Use Win32 COM (`shortcuts.rs`), DWM (`window.rs`), `ShellExecuteW` (`commands.rs`), vendor-namespace `is_allowed_hook_registry_key`, and CryptoAPI (`certs.rs`); never shell out to PowerShell, `cmd.exe`, VBScript, `certutil`, or `rundll32`.
  - Enforce strict CSP without `script-src 'unsafe-inline'` or `'wasm-unsafe-eval'`, and narrow capabilities (no `core:default`).
- **CLI & Client (`packages/cli`, `packages/client`)**:
  - Keep `packages/cli/scripts/bundle-assets.cjs` and `.npmignore` free of `node_modules/`, `target/`, `dist/`, `gen/`, `payload/`, `.payload_staging/`, `fuzz/`, `*.seed.hex`, and AI docs.
  - Resolve CLI package paths via `getCliRootDir()` (`init.ts`) and Tauri CLI via `resolveTauriCliCommand()` (`exec.ts`), validate key/seed hygiene via `validatePrivateKeyFileHygiene()`, and use pure-Node streaming ZIP creation (`archiver.ts`).
  - Keep `packages/cli/bin/tci.js` invoking `createProgram().parse(process.argv)`, release signing mandatory, and `tci cert keygen --hybrid` producing 32-byte ML-DSA-65 seeds.
- **Verification**:
  - Run `npm run orchestrate`, `cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings`, `cargo audit`, and `bun audit --audit-level=moderate`.
