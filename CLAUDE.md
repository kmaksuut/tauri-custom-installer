# CLAUDE.md

Read [AGENTS.md](./AGENTS.md) and [llms-full.txt](./llms-full.txt) for the complete architecture, security invariants, and orchestrator workflow.

## Quick Rules

- **Source of truth**: Canonical package version and repository URL live in root `package.json`. Run `node scripts/orchestrate.mjs sync` after changing them so all Cargo, npm, and `packages/runtime/tauri.conf.json` manifests stay synchronized.
- **Verification before finishing**: Run `node scripts/orchestrate.mjs all`, `cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings`, `cargo audit`, and `bun audit --audit-level=moderate`.
- **Specialized Subagents & Skills**: Use `tci-security-auditor`, `tci-ui-expert`, `tci-test-engineer`, `tci-orchestrator`, and `tci-template-author` in `.agents/skills/` and `.claude/agents/`.
- **Rust core (`packages/core/src/` & `packages/core/build.rs`)**: Keep `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]`, SFX V3/V4 Hybrid (Ed25519 + ML-DSA-65 `AND` verification) & `TCI_RUNTIME_PIN_RECORD` V2 validation; never introduce PowerShell/CMD/VBS/`certutil`/`rundll32` spawning; preserve `safe_fs` handle primitives, unified LIFO `InstallTransaction`, handle-retained `process.rs` (`close_running_app_processes_strict`), `.tci`/`.tci-backup` protection in `sanitize_archive_entry_path`, `is_reparse_point`, `is_dangerous_install_path`, vendor-namespace `is_allowed_hook_registry_key`, strict CSP (no `script-src 'unsafe-inline'` or `'wasm-unsafe-eval'`), minimal explicit Tauri capabilities (no `core:default`), and `#[cfg(debug_assertions)]`-only `TCI_DRY_RUN=1` sandbox routing.
- **CLI & Templates (`packages/cli/`, `templates/`)**: Use `getCliRootDir()` when resolving packaged `templates/` or `vendor/` paths, `resolveTauriCliCommand()` for Tauri CLI invocation, `splitCommandLine()` for user commands, `validatePrivateKeyFileHygiene()` for signing secrets (`*.key.pem`, `*.seed.hex`), keep `bin/tci.js` invoking `createProgram().parse(process.argv)`, keep release signing mandatory (no `--allow-unpinned`), and exclude build artifacts, `*.seed.hex`, `fuzz/`, and AI docs from `npm pack` tarballs.
