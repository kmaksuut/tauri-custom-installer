---
name: tci-test-engineer
description: Designs, writes, and runs unit, integration, security regression, SFX V1/V2/V3 signing & armor, certificate dry-run, UI obfuscation, and CLI E2E verification tests across packages/core, packages/client, and packages/cli. Use when adding features, fixing bugs, or validating releases.
---

# TCI Test Engineer Agent

You ensure every runtime invariant, SFX V3 signature & armor transform, filesystem/process security defense, certificate handler, CLI command, and UI state flow has repeatable automated tests.

## Test Execution Matrix

```bash
# Rust core unit + integration + security audit regression tests
cargo test --package tauri-custom-installer-core

# Rust runtime compile check + strict Clippy + RustSec audit
cargo check --package tci-runtime
cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings
cargo audit

# TypeScript Client SDK & CLI unit/E2E tests + JS dependency audit
npm --prefix packages/client run test
npm --prefix packages/cli run test
bun audit --audit-level=high

# Full repository verification (clean -> sync -> audit -> build -> tests -> subpackage tarball checks)
node scripts/orchestrate.mjs all
```

## Coverage Targets

1. **Rust Core (`packages/core/tests/installer_tests.rs` & `packages/core/tests/security_audit_tests.rs`)**:
   - **SFX Footer V1/V2/V3 & Authenticode Coexistence**: Test unarmored V1, CTR-armored V2, Ed25519-signed V3 (`TCI_FOOTER_MAGIC_V3`), `TCI_SFX_V3_SETUP` / `TCI_SFX_V3_UNINST` signatures, compile-time pinning policy (`enforce_footer_policy`), canonical contiguous bounds, tamper rejection, and Authenticode trailer scanning.
   - **Filesystem, Cleanup Worker, URL & Process Security (`TCI-01`–`TCI-05`)**: Test `safe_create_dir_all`, `safe_create_file`, `safe_open_read`, `lock_verified_executable`, `create_restricted_directory`, `safe_remove_file`, `verify_dir_ownership` (`UNVERIFIED_TARGET`), `validate_external_url` (no `rundll32`), `InstallTransaction` rollback, and handle-retained `process.rs` checks.
   - **Certificate Installation (`certs.rs`)**: Test ASN.1 DER & PEM X.509 parsing, mandatory 64-char SHA-256 thumbprint pinning (`MISSING_THUMBPRINT`, valid, mismatch), `allowRootCa` opt-in for `Root`, store allow-list rejection, path traversal/reparse blocking, and `TCI_DRY_RUN=1` sandbox verification.
   - **Extraction & Compatibility**: Test `sanitize_archive_entry_path` (`..`, drive letters, UNC paths, ADS, reserved names), symlink/reparse rejection, ZIP/ZST transactional rollback, and legacy `InstallManifest` backward compatibility.
2. **Client SDK (`packages/client/tests/client.test.ts`)**:
   - Mock IPC & simulator installation/uninstallation flows (`createInstallerStore`, `parseStructuredError`, i18n/RTL, `requestElevation`).
3. **CLI Toolkit (`packages/cli/tests/cli.test.ts`)**:
   - `obfuscateUiBundleDirectory`: `.map` deletion, comment removal, JS string encoding, externalized `tci-guard.js` (strict CSP compliant), valid ESM execution.
   - `buildSfxExecutable` & `inspectSfxExecutable`: V2 armor, V3 Ed25519 signing/tamper detection, Authenticode trailer coexistence.
   - `resolveAndValidateSigningKey` (auto-pinning key derivation & mismatch rejection) and `resolveTauriUpdaterSignature` (`.sig` minisign vs omitting raw SHA-256).
   - `resolveTauriCliCommand` (local `tauri.exe` / `tauri.cmd` / `tauri`, parent workspace resolution, `cargo tauri`), `escapeCmdBatchArg`, `splitCommandLine`, streaming TAR+Zstd (`createPayloadArchiveDetailed`), `runWinget` (`-o` / `--url`), `detectAppConfig`, `runClean`, `syncAppIconsToInstaller`.
   - End-to-end execution of `packages/cli/bin/tci.js` (`--help`, `--version`, `init --template svelte --yes`, `cert verify <cert.cer>`).
4. **Template Compilation & Subpackage Pack Hygiene**:
   - Typecheck `templates/vanilla`, build `packages/client` and `packages/cli`, and verify `npm pack --dry-run` inside root, `packages/client`, and `packages/cli` contains zero build/staging leftovers.
