---
name: tci-orchestrator
description: Maintains repository health for tauri-custom-installer by cleaning temporary artifacts, synchronizing versions and metadata across npm and Cargo manifests, auditing security and template parity, and verifying builds and tarballs. Use when triaging bugs, preparing releases, updating versions, or cleaning the workspace.
---

# TCI Repository Orchestrator

This repository includes a zero-dependency permanent orchestrator script at `scripts/orchestrate.mjs`. Run it whenever migrating versions, debugging cross-package mismatches, fixing security issues, or validating releases.

## Commands

- **Full orchestration (`clean` -> `sync` -> `audit` -> `verify`)**:
  ```bash
  node scripts/orchestrate.mjs all
  # or: npm run orchestrate
  ```
- **Clean disposable artifacts**:
  ```bash
  node scripts/orchestrate.mjs clean
  # preview only: node scripts/orchestrate.mjs clean --dry-run
  ```
  Removes `templates/*/{dist,src-tauri/gen,src-tauri/payload,.tci,.tci-sdk,.payload_staging}` and `examples/sample-tauri-app/installer/{dist,src-tauri/gen,src-tauri/payload,.payload_staging}`, plus empty orphan directories outside `node_modules/`, `.git/`, and `target/`.
- **Synchronize versions and repository metadata**:
  ```bash
  node scripts/orchestrate.mjs sync
  # preview only: node scripts/orchestrate.mjs sync --dry-run
  ```
  Reads the canonical `version` and `repository.url` from root `package.json` and synchronizes them into:
  - `packages/cli/package.json` and `packages/client/package.json`
  - `packages/core/Cargo.toml` and `packages/runtime/Cargo.toml`
  - `packages/runtime/tauri.conf.json`
  - All `templates/*/package.json` and `templates/*/src-tauri/Cargo.toml`
  - `examples/sample-tauri-app/installer/{package.json,src-tauri/Cargo.toml}`
- **Static security, diff & UI parity audits**:
  ```bash
  node scripts/orchestrate.mjs audit
  node scripts/orchestrate.mjs audit:ui
  node scripts/orchestrate.mjs audit:diff
  ```
  Verifies:
  1. Version, `publishConfig.access = "public"`, and repository URL parity across every `package.json`, `Cargo.toml`, and `packages/runtime/tauri.conf.json`.
  2. Template parity across all templates in `templates/` (`README.md`, `index.html`, `package.json`, `src-tauri/Cargo.toml`, `@tauri-custom-installer/client`, `validateInstallPath`, `checkRunning`, error/uninstall flows, and WebGL guards in `futuristic-3d`).
  3. Rust core security invariants (`get_authoritative_manifest`, `sanitize_archive_entry_path`, `is_reparse_point`, `safe_create_dir_all`, `safe_create_file`, `lock_verified_executable`, `create_restricted_directory`, `verify_dir_ownership`, `validate_external_url`, `is_allowed_hook_registry_key`, `verify_v3_footer`, `require_pinned_v3`, `InstallTransaction`, `MISSING_THUMBPRINT`, `ELEVATION_REQUIRED`), strict CSP (zero `script-src 'unsafe-inline'`), and absence of `powershell`/`cmd.exe`/`wscript`/`cscript`/`certutil`/`rundll32` shell-outs.
  4. Presence of AI contributor & LLM tooling (`AGENTS.md`, `CLAUDE.md`, `llms.txt`, `llms-full.txt`, `CHANGELOG.md`, `.cursor/rules/tauri-custom-installer.mdc`, `.github/copilot-instructions.md`, `.agents/skills/*`).
  5. Secret/diff hygiene (no `.pfx`, `.p12`, `.key`, `.env`, `certs/`, private key PEMs, or `eval`/`new Function`) and tarball cleanliness.
- **Build & test verification**:
  ```bash
  node scripts/orchestrate.mjs verify
  ```
  Builds `@tauri-custom-installer/client` and `@tauri-custom-installer/cli`, runs client & CLI unit/E2E tests, typechecks `templates/vanilla`, runs `cargo test --package tauri-custom-installer-core`, and inspects `npm pack --dry-run` in root, `packages/client`, and `packages/cli`.
- **Additional Release / CI Security Checks**:
  ```bash
  cargo check --package tci-runtime
  cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings
  cargo audit
  bun audit --audit-level=moderate
  ```

## Downstream User CLI Equivalents

For applications initialized with `tci init`:
- `tci check` (`tci doctor`): Inspect toolchain prerequisites (including local/global/cargo Tauri CLI), `installer/node_modules`, `tci.config.json` sync, SDK/core paths, and prebuilt runtime status.
- `tci dev [--tauri]`: Launch browser HMR simulator or native sandboxed Tauri window (`TCI_DRY_RUN=1`).
- `tci upgrade [--template <name>] [--reset-ui] [--dry-run]`: Upgrade vendored `.tci-sdk/client`, `src-tauri/core`, `installer.config.json`, `Cargo.toml`, `tauri.conf.json`, `capabilities/`, and `installer/AGENTS.md` without overwriting custom UI files unless `--reset-ui` is specified.
- `tci clean [--all] [--dry-run]`: Clean `.payload_staging`, `payload`, `gen`, `dist`, and `.tci` caches in an app workspace.
