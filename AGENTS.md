# AGENTS.md — Tauri Custom Installer Contributor & AI Guide

Welcome to `tauri-custom-installer` (`tci`). This repository is a monorepo (MIT License) for building modern, customizable, web-based Windows installers for Tauri v2 applications without NSIS.

## Repository Architecture

- `packages/core` (`tauri-custom-installer-core`): Rust core library implementing `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]`, compile-time publisher key validation (`build.rs` emitting 97-byte `TCI_RUNTIME_PIN_RECORD` V2 for `TCI_TRUSTED_PUBKEY_HEX` + `TCI_TRUSTED_PQ_PUBKEY_SHA256` + `TCI_REQUIRE_HYBRID=1`), SFX V3 (360-byte Ed25519-signed) & SFX V4 Hybrid Post-Quantum (216-byte footer + `<= 16 KB` `TCI_SIG4` TLV sigblock with Ed25519 **AND** FIPS 204 `ml-dsa` ML-DSA-65 + unconditional V1/V2 & hybrid downgrade rejection via `enforce_footer_policy` + PE-canonical Authenticode-tolerant scanning and trailer validation in `footer.rs`), handle-verified reparse/hardlink/TOCTOU filesystem primitives with AV-lock retries (`safe_fs.rs`), streaming `.tar.zst` / `.zip` extraction (`extractor.rs` with `.tci`/`.tci-backup`/`.tci-tx-backup` sanitizer), unified LIFO rollback journal (`transaction.rs` covering pre/post hooks and file backup/restore), disk & deny-list validation (`disk.rs`), native Win32 COM shortcuts + AUMID (`shortcuts.rs`), Win11 DWM border removal (`window.rs`), scope-aware Windows Registry snapshots + RFC 3986 scheme validation + `#[cfg(debug_assertions)]` `TCI_DRY_RUN=1` sandbox (`registry.rs`), mandatory-pin Win32 CryptoAPI certificate lifecycle with opt-in `root-ca-install` feature (`certs.rs`), fail-closed handle-retained directory-scoped process control (`process.rs`: `close_running_app_processes_strict`, legacy `kill_processes` removed), ownership-verified uninstaller & ACL-restricted cleanup worker (`uninstaller.rs`), `ShellExecuteW` UAC + de-elevated child/browser/folder-picker (`CreateProcessWithTokenW`) + vendor-namespace hook registry allow-list (`commands.rs`), strict-CSP `tci://` custom protocol + elevated WebView2 profile isolation + DLL search-order hardening (`lib.rs`, no `'unsafe-inline'` or `'wasm-unsafe-eval'`), and 5 `cargo-fuzz` targets under `packages/core/fuzz/`.
- `packages/runtime` (`tci-runtime`): Minimal prebuilt Tauri v2 runtime executable bundled into Single-File SFX installers (`[tci-runtime.exe][ui.zip][payload][manifest][optional V4 TCI_SIG4 sigblock][TciFooter][optional Authenticode]`), using minimal explicit capabilities (`core:event:allow-listen`, `allow-unlisten`, `core:window` — no `core:default`).
- `packages/client` (`@tauri-custom-installer/client`, ESM, published on npmjs.com via OIDC): Framework-agnostic TypeScript SDK (`InstallerApi`, `createInstallerStore`, `parseStructuredError`, simulator mock for browser dev) plus bindings for `react`, `svelte`, `vue`, and `solid`.
- `packages/cli` (`@tauri-custom-installer/cli`, CJS, published on npmjs.com via OIDC, bins `tci` and `tauri-custom-installer` via `bin/tci.js`, Node `>= 20.19.0`): CLI toolkit providing `init`, `dev` (`--tauri` native dry-run sandbox with `resolveTauriCliCommand`), `build` (streaming TAR+Zstd, zero-dependency pure-Node streaming PKZIP DEFLATE writer replacing `archiver`, external `tci-guard.js` obfuscation, mandatory release Ed25519 SFX V3 or V4 Hybrid `@noble/post-quantum` ML-DSA-65 signing, `TCI_RUNTIME_PATH` & key file hygiene validation, updater `.sig`), `cert` (`check`, `generate`, `keygen [--hybrid]`, `verify` for `.exe` V3/V4/pins & `.cer`), `upgrade` (`update`), `clean`, `winget`, and `check` (`doctor`).
- `templates/`: Official UI starter templates (`react`, `nebula-3d`, `svelte`, `vue`, `vanilla`).
- `scripts/orchestrate.mjs`: Permanent repository orchestrator (`clean`, `sync`, `audit`, `audit:diff`, `audit:ui`, `verify`, `all`).
- `.agents/skills/` & `.claude/agents/`: Specialized AI skills and subagent definitions (`tci-orchestrator`, `tci-template-author`, `tci-security-auditor`, `tci-ui-expert`, `tci-test-engineer`).

## Mandatory Security & Architectural Invariants

1. **Authoritative Manifest, Pinning & SFX V3/V4 Trust Boundary**: Sensitive metadata (`app_name`, `app_id`, `executable_name`, `hooks`, `certificates`, `url_schemes`, `file_associations`, `add_to_path`, `uncompressed_size_bytes`) MUST be read by Rust core via `get_authoritative_manifest()`, NEVER trusted from unverified frontend IPC payloads. Release builds fail closed without a pinned `TCI_TRUSTED_PUBKEY_HEX`, `enforce_footer_policy` unconditionally rejects V1/V2 packages, and `TCI_REQUIRE_HYBRID=1` rejects classical-only V3 downgrades and requires BOTH Ed25519 and ML-DSA-65 (`AND`) signatures to pass.
2. **Zero Shell-Out for OS Integration**: Shortcuts, folder dialogs (`shortcuts.rs`), UAC elevation & validated HTTP/HTTPS URL launching (`commands.rs` via `ShellExecuteW`), and certificate store installation (`certs.rs`) use native Win32 COM / Shell / CryptoAPI. Do NOT shell out to PowerShell, `cmd.exe`, `certutil`, `rundll32`, or VBScript (`wscript`/`cscript`).
3. **Handle-Verified Filesystem, Cleanup Worker, Transaction, Process & Bomb Guards**: Always validate archive paths with `sanitize_archive_entry_path` (rejecting `.tci-backup`, `.tci-tx-backup`, and `.tci/*` metadata except `.tci/certs/<file>`), reject symlinks/reparse points (`is_reparse_point`) and multi-link hardlinks (`nNumberOfLinks > 1`), use `safe_fs` handle primitives (`safe_create_dir_all`, `safe_create_file` via `CREATE_NEW`, `safe_open_read`, `safe_replace_file_from_temp`, `lock_verified_executable`, `create_restricted_directory`), wrap pre/post hooks and extraction inside unified `InstallTransaction`, enforce `MAX_SINGLE_FILE_BYTES` (4 GB) and `MAX_TOTAL_EXTRACTED_BYTES` (16 GB) in `extractor.rs`, retain verified process handles + `GetProcessTimes` checks in `process.rs` (`close_running_app_processes_strict`), keep `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]` in `lib.rs`, and preserve dangerous install path protections in `disk.rs`.
4. **Protocol, Certificate, Sandbox & Hook Safety**: `tci://` URI paths in `packages/core/src/lib.rs` must decode via `percent_decode_path`, validate via `sanitize_archive_entry_path`, and enforce strict CSP (no `script-src 'unsafe-inline'` or `'wasm-unsafe-eval'`). Declarative registry hooks (`run_declarative_hooks` in `commands.rs`) must preserve vendor-namespace `is_allowed_hook_registry_key` restrictions; `TCI_DRY_RUN=1` MUST stay gated behind `#[cfg(debug_assertions)]` in `registry.rs`. Certificate installation (`certs.rs`) must require a 64-char SHA-256 thumbprint (`MISSING_THUMBPRINT`) and enforce store allow-lists (with `Root` gated behind opt-in Cargo feature `root-ca-install` + `allowRootCa`). Remember SHA-256 CTR armoring is obfuscation, not confidentiality encryption.
5. **Template UI Parity**: Every template in `templates/*` must use `@tauri-custom-installer/client`, validate the install path via `InstallerApi.validateInstallPath` before installing, check/handle running processes with stored `process_ids` via `InstallerApi.checkRunning`, guard WebGL context failures gracefully, and support install + uninstall modes (including error and running-process recovery views).

## Common Commands

- Orchestrate full hygiene, version sync, security audit, and tests:
  `npm run orchestrate`
- Run individual orchestrator stages:
  `npm run orchestrate:audit` | `node scripts/orchestrate.mjs audit:diff` | `node scripts/orchestrate.mjs audit:ui` | `npm run orchestrate:sync` | `npm run orchestrate:clean` | `npm run orchestrate:verify`
- Build TypeScript Client SDK & CLI:
  `npm run build`
- Run Rust Core Tests, Clippy & Security Audit:
  `cargo test --package tauri-custom-installer-core`
  `cargo check --package tci-runtime`
  `cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings`
  `cargo audit`
- Run Client SDK, CLI Tests & JS Dependency Audit:
  `npm --prefix packages/client run test`
  `npm --prefix packages/cli run test`
  `bun audit --audit-level=moderate`
- Inspect Publish Tarball Hygiene (run inside each subpackage directory, not via `npm --prefix`):
  `Push-Location packages/cli; npm pack --dry-run; Pop-Location`

## Adding or Updating Templates & Versions

- Update canonical `version` and `repository.url` in root `package.json`, then run `npm run orchestrate:sync` to propagate across all JS, Rust, and `packages/runtime/tauri.conf.json` manifests automatically.
- Keep build artifacts (`dist/`, `node_modules/`, `src-tauri/gen/`, `src-tauri/payload/`, `.payload_staging/`), signing secrets (`*.key.pem`, `*.seed.hex`, `*.pfx`), `packages/core/fuzz/`, and AI docs (`AGENTS.md`, `CLAUDE.md`, `llms*.txt`, `.agents/`, `.claude/`, `.cursor/`) out of version control/secrets and npm tarballs.
- When adding a new template under `templates/<name>`, update `AVAILABLE_TEMPLATES` in `packages/cli/src/commands/init.ts`, update `.github/workflows/ci.yml`, and run `npm run orchestrate:audit`.
