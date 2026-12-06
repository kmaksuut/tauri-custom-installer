# AGENTS.md — Tauri Custom Installer Contributor & AI Guide

Welcome to `tauri-custom-installer` (`tci`). This repository is a monorepo (MIT License) for building modern, customizable, web-based Windows installers for Tauri v2 applications without NSIS.

## Repository Architecture

- `packages/core` (`tauri-custom-installer-core`): Rust core library implementing compile-time publisher key validation (`build.rs`), SFX V1/V2/V3 (360-byte Ed25519-signed manifest + `enforce_footer_policy` + Authenticode-tolerant scanning in `footer.rs`), handle-verified reparse/TOCTOU filesystem primitives (`safe_fs.rs`: `safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`, `safe_remove_file`, `atomic_write_file`), streaming `.tar.zst` / `.zip` extraction (`extractor.rs`), full-lifecycle rollback journal (`transaction.rs`), disk & deny-list validation (`disk.rs`), native Win32 COM shortcuts + AUMID (`shortcuts.rs`), scope-aware Windows Registry snapshots + `TCI_DRY_RUN=1` sandbox (`registry.rs`), mandatory-pin Win32 CryptoAPI certificate lifecycle (`certs.rs`), fail-closed handle-retained directory-scoped process control (`process.rs`), ownership-verified uninstaller & ACL-restricted cleanup worker (`uninstaller.rs`), `ShellExecuteW` UAC/URL handling (`commands.rs`), and strict-CSP `tci://` custom protocol (`lib.rs`).
- `packages/runtime` (`tci-runtime`): Minimal prebuilt Tauri v2 runtime executable bundled into Single-File SFX installers (`[tci-runtime.exe][ui.zip][payload][manifest][TciFooter][optional Authenticode]`).
- `packages/client` (`@tauri-custom-installer/client`, ESM, published on npmjs.com via OIDC): Framework-agnostic TypeScript SDK (`InstallerApi`, `createInstallerStore`, `parseStructuredError`, simulator mock for browser dev) plus bindings for `react`, `svelte`, `vue`, and `solid`.
- `packages/cli` (`@tauri-custom-installer/cli`, CJS, published on npmjs.com via OIDC, bins `tci` and `tauri-custom-installer` via `bin/tci.js`): CLI toolkit providing `init`, `dev` (`--tauri` native dry-run sandbox with `resolveTauriCliCommand`), `build` (streaming TAR+Zstd, external `tci-guard.js` obfuscation, auto-pinned SFX V3 Ed25519 / V2 armoring, `--allow-unpinned`, updater `.sig`), `cert` (`check`, `generate`, `keygen`, `verify` for `.exe` & `.cer`), `upgrade` (`update`), `clean`, `winget`, and `check` (`doctor`).
- `templates/`: Official UI starter templates (`react`, `futuristic-3d`, `svelte`, `vue`, `vanilla`).
- `scripts/orchestrate.mjs`: Permanent repository orchestrator (`clean`, `sync`, `audit`, `audit:diff`, `audit:ui`, `verify`, `all`).
- `.agents/skills/` & `.claude/agents/`: Specialized AI skills and subagent definitions (`tci-orchestrator`, `tci-template-author`, `tci-security-auditor`, `tci-ui-expert`, `tci-test-engineer`).

## Mandatory Security & Architectural Invariants

1. **Authoritative Manifest Trust Boundary**: Sensitive metadata (`app_name`, `app_id`, `executable_name`, `hooks`, `certificates`, `url_schemes`, `file_associations`, `add_to_path`, `uncompressed_size_bytes`) MUST be read by Rust core via `get_authoritative_manifest()` (appended SFX manifest or compiled-in config), NEVER trusted from unverified frontend IPC payloads. Release builds fail closed on missing authoritative manifest.
2. **Zero Shell-Out for OS Integration**: Shortcuts, folder dialogs (`shortcuts.rs`), UAC elevation & validated HTTP/HTTPS URL launching (`commands.rs` via `ShellExecuteW`), and certificate store installation (`certs.rs`) use native Win32 COM / Shell / CryptoAPI. Do NOT shell out to PowerShell, `cmd.exe`, `certutil`, `rundll32`, or VBScript (`wscript`/`cscript`).
3. **Handle-Verified Filesystem, Cleanup Worker, Process & Bomb Guards**: Always validate archive paths with `sanitize_archive_entry_path`, reject symlinks/reparse points (`is_reparse_point`), use `safe_fs` handle primitives (`safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`), enforce `MAX_SINGLE_FILE_BYTES` (4 GB) and `MAX_TOTAL_EXTRACTED_BYTES` (16 GB) in `extractor.rs`, retain verified process handles + `GetProcessTimes` checks in `process.rs`, and keep dangerous install path protections in `disk.rs`.
4. **Protocol, Certificate, SFX V3 & Hook Safety**: `tci://` URI paths in `packages/core/src/lib.rs` must decode via `percent_decode_path`, validate via `sanitize_archive_entry_path`, and enforce strict CSP (no `script-src 'unsafe-inline'`). Declarative registry hooks (`run_declarative_hooks` in `commands.rs`) must preserve `is_allowed_hook_registry_key` restrictions and `TCI_DRY_RUN=1` sandbox redirection (`Software\tci-sandbox\...`). Certificate installation (`certs.rs`) must require a 64-char SHA-256 thumbprint (`MISSING_THUMBPRINT`), enforce store allow-lists (`allowRootCa` for `Root`), and keep `TCI_DRY_RUN=1` no-op safety. Remember SHA-256 CTR armoring is obfuscation, not confidentiality encryption.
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
  `bun audit --audit-level=high`
- Inspect Publish Tarball Hygiene (run inside each subpackage directory, not via `npm --prefix`):
  `Push-Location packages/cli; npm pack --dry-run; Pop-Location`

## Adding or Updating Templates & Versions

- Update canonical `version` and `repository.url` in root `package.json`, then run `npm run orchestrate:sync` to propagate across all JS, Rust, and `packages/runtime/tauri.conf.json` manifests automatically.
- Keep build artifacts (`dist/`, `node_modules/`, `src-tauri/gen/`, `src-tauri/payload/`, `.payload_staging/`) out of version control and npm tarballs.
- When adding a new template under `templates/<name>`, update `AVAILABLE_TEMPLATES` in `packages/cli/src/commands/init.ts`, update `.github/workflows/ci.yml`, and run `npm run orchestrate:audit`.
