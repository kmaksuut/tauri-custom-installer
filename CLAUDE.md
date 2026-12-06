# CLAUDE.md

Read [AGENTS.md](./AGENTS.md) and [llms-full.txt](./llms-full.txt) for the complete architecture, security invariants, and orchestrator workflow.

## Quick Rules

- **Source of truth**: Canonical package version and repository URL live in root `package.json`. Run `node scripts/orchestrate.mjs sync` after changing them so all Cargo, npm, and `packages/runtime/tauri.conf.json` manifests stay synchronized.
- **Verification before finishing**: Run `node scripts/orchestrate.mjs all`, `cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings`, `cargo audit`, and `bun audit --audit-level=high`.
- **Specialized Subagents & Skills**: Use `tci-security-auditor`, `tci-ui-expert`, `tci-test-engineer`, `tci-orchestrator`, and `tci-template-author` in `.agents/skills/` and `.claude/agents/`.
- **Rust core (`packages/core/src/` & `packages/core/build.rs`)**: Never introduce PowerShell/CMD/VBS/`certutil`/`rundll32` spawning for shortcuts, URLs, registry, or certificate operations; preserve `safe_fs` handle primitives (`safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`), handle-retained `process.rs`, `sanitize_archive_entry_path`, `is_reparse_point`, `is_dangerous_install_path`, `is_allowed_hook_registry_key`, strict CSP (no `script-src 'unsafe-inline'`), and `TCI_DRY_RUN=1` sandbox routing in `registry.rs`, `certs.rs`, and `commands.rs`.
- **CLI & Templates (`packages/cli/`, `templates/`)**: Use `getCliRootDir()` when resolving packaged `templates/` or `vendor/` paths, use `resolveTauriCliCommand()` for Tauri CLI invocation (`dev --tauri`, `check`, `build`), use `splitCommandLine()` when parsing user commands (`beforeBuildCommand`, `signCommand`), keep `bin/tci.js` invoking `createProgram().parse(process.argv)`, and keep generated files (`dist/`, `payload/`, `gen/`, `.payload_staging/`) out of `npm pack`.
