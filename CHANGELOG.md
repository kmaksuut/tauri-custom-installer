# Changelog

All notable changes to `tauri-custom-installer` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.3] - 2026-12-18

### Security
- **PE Authenticode Canonical Hashing & Trailer Validation (`packages/core/src/footer.rs`, `packages/cli/src/utils/sfx.ts`, `tci build`)**: Canonicalized PE `CheckSum` and `IMAGE_DIRECTORY_ENTRY_SECURITY` (`DataDirectory[4]`) across runtime SHA-256 digests so Authenticode signatures coexist cleanly with SFX V3/V4 pinning, added `verify_pe_trailer_integrity` to reject non-Authenticode trailing slack bytes, and added `tci build --require-authenticode`.
- **Hardlinks, Non-Truncating Writes & AV Lock Retries (`packages/core/src/safe_fs.rs`, `extractor.rs`, `transaction.rs`)**: Enforced `nNumberOfLinks == 1` via `GetFileInformationByHandleEx` (`FileStandardInfo`), switched overwrites to non-truncating `CREATE_NEW` / atomic `FileRenameInfo` staging (`atomic_write_file`, `safe_replace_file_from_temp`), added bounded retries for transient Defender `ERROR_SHARING_VIOLATION` locks during extraction and rollback cleanup, and replaced recursive tree deletions with handle-verified traversal.
- **Uninstaller Trust Boundary, Elevated WebView2 Isolation & DLL Hardening (`packages/core/src/{uninstaller.rs,lib.rs,commands.rs}`, `packages/runtime/build.rs`, `templates/*/src-tauri/build.rs`)**: Validated every `.tci/manifest.json` file/entry at uninstall time via opened-handle checks inside the verified install root (`verify_dir_ownership`, failing closed with `UNVERIFIED_TARGET`); isolated elevated `WEBVIEW2_USER_DATA_FOLDER` under restricted `%ProgramData%\tci-webview2`; de-elevated child app launches, external URL opening, and `IFileOpenDialog` folder picking to the interactive Explorer token via `CreateProcessWithTokenW`; and enforced `/DEPENDENTLOADFLAG:0x800` + `SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)` + `SetDllDirectoryW("")`.
- **URL Scheme Ownership & Root CA Opt-In Gate (`packages/core/src/{registry.rs,certs.rs,Cargo.toml}`)**: Enforced strict RFC 3986 URL scheme validation (`^[A-Za-z][A-Za-z0-9+.-]{0,63}$`, blocking reserved/`ms-*` schemes), per-hive `TciOwnerAppId` multi-app ownership handoff and HKCU/HKLM shadowing cleanup, and gated Windows `Root` CA store enrollment behind opt-in Cargo feature `root-ca-install` (disabled by default) + `allowRootCa`.
- **Supply Chain & Fuzzing (`deny.toml`, `packages/core/fuzz/`, `.github/workflows/{ci.yml,release.yml}`)**: Added `deny.toml`, `fuzz_manifest_parser` `cargo-fuzz` target, and automated `cargo deny check advisories sources` / `bun audit` CI gates.

### Changed
- **React Multi-Step Wizard (`templates/react`)**: Converted the React starter template from Express/Customize into a classic **Welcome → License → Destination → Shortcuts & Ready → Install → Finish** wizard (`WelcomeStep.tsx`, new `LicenseStep.tsx`, new `DestinationStep.tsx`, `OptionsStep.tsx`, 6-step `StepIndicator.tsx`) preserving `@tauri-custom-installer/client/react` parity and `ElectricBorder` / `SpotlightCard` visual design.
- **Canonical `3d` Template Rename & Alias Removal (`templates/3d`)**: Renamed `templates/nebula-3d` to `templates/3d` and removed legacy template aliases from `tci init`, READMEs, and documentation.
- **Updated npm Metadata & Minimum Node.js Engine (`packages/cli`, `packages/client`)**: Refreshed npm package descriptions, keywords, homepage/bugs fields, and READMEs across `@tauri-custom-installer/cli` and `@tauri-custom-installer/client`; raised minimum `engines.node` to `>= 22.12.0`.

### Dependencies
- **JS/TS & Templates**: Upgraded `typescript` (`^7.1.2`), `commander` (`^15.1.0`), `resedit` (`^3.1.1`), `vite` (`^8.4.4`), `tailwindcss` & `@tailwindcss/vite` (`^4.3.5`, replacing legacy PostCSS/Tailwind v3 configs in `react` and `3d`), `lucide-react` (`^1.94.0`), `three` & `@types/three` (`^0.187.0`), `@tauri-apps/api` (`^2.13.0`), `react` / `react-dom` (`^19.3.1`), `tailwind-merge` (`^3.7.3`), `svelte` (`^5.61.1`), `@sveltejs/vite-plugin-svelte` (`^7.3.3`), `vue` (`^3.5.48`), `@vitejs/plugin-vue` (`^6.1.2`), and `@vitejs/plugin-react` (`^6.3.1`).
- **Rust (`packages/core`, `Cargo.lock`)**: Updated `tauri` (`2.13.1`), `tauri-build` (`2.8.1`), `wry` (`0.58.2`), `zip` (`9.10.0`), and `serde_json` (`1.0.157`).

## [0.4.2] - 2026-12-18

### Fixed
- **UI Obfuscator & Strict CSP (`packages/cli`, `packages/runtime`)**: Fixed `obfuscator.ts` missing whitespace after `return`, `throw`, `typeof`, `delete`, `void`, `yield`, and `await` when minifying string/JSON tokens, which previously caused syntax errors in bundled SFX UIs. Extracted the runtime bootstrap script into external `packages/runtime/dist/bootstrap.js` for strict `tci://` CSP compliance.
- **Frameless Transparent Window & Corner Purity (`packages/core`, all templates)**: Set `"shadow": false` across `packages/runtime` and all template `tauri.conf.json` files, disabled Windows DWM shadow/backdrop/corner rounding (`set_shadow(false)`, `DWMSBT_NONE`, `DWMWCP_DONOTROUND`, `DWMWA_COLOR_NONE`) in `packages/core/src/window.rs`, removed frosted `backdrop-blur` and outer `box-shadow`/`shadow-2xl` wrappers, aligned `ElectricBorder` (`pad = 6`) with clamped glow blur (`3.5` / `2.0` / `1.0`), and standardized a pure-transparent `6px` outer margin with `18px` rounded corners across `react`, `nebula-3d`, `svelte`, `vue`, `vanilla`, and `sample-tauri-app`.
- **Live Dev Mode (`tci dev --tauri`)**: Moved `custom-protocol` to default Cargo features instead of hardcoding it on the `tauri` dependency so `tci dev --tauri` loads the live Vite `devUrl`; added foreground window surfacing (`unminimize`, `show`, `center`, topmost pulse, `set_focus`) in `packages/core/src/window.rs` so the installer window appears above the terminal on launch.
- **Windows Vite `EBUSY` Watcher Crash**: Added `server.watch.ignored` (regex + string rules for `src-tauri`, `target`, `.payload_staging`, `dist`) to all template `vite.config.ts` files and auto-injected `ensureViteDevWatchIgnored()` / `ensureCargoCustomProtocolFeature()` in `tci dev --tauri` and `tci upgrade`.
- **Template Switching & Cleanup (`tci init --force` / `--reset-ui`)**: Cleaned stale `src/`, `postcss.config.*`, `tailwind.config.*`, and `node_modules/.vite` caches when switching templates so leftover framework configs do not break the newly initialized template. Also fixed truncation in `StepIndicator.tsx` (`Signed • Rollback`).

### Changed
- **Automated Signing & Cert CLI DX (`tci init`, `tci build`, `tci cert`)**: `tci init` now automatically generates Hybrid Ed25519 + ML-DSA-65 SFX V4 keys into `./installer/certs/` by default (`--no-keygen`, `--no-hybrid` opt-outs); local `tci build` auto-generates keys via `--auto-keygen` (or defaults locally while staying strict in CI); `tci cert keygen` / `generate` support `--write-config` / `--no-write-config` and `--force`; CLI commands now resolve parent project root cleanly even when invoked inside `./installer/`.

### Dependencies
- Upgraded Rust dependencies in `packages/core/Cargo.toml` and `Cargo.lock`: `dirs` to `7.0.0`, `zstd` to `0.14.5`, and `windows-sys` to `0.101.0`.

## [0.4.1] - 2026-12-17

### Changed
- **Revamped `react` Template (`ElectricBorder` + Spotlight UI)**: Redesigned `templates/react` with ReactBits-inspired zero-dependency primitives (`ElectricBorder`, `SpotlightCard`, `AuroraBackground`, `ShinyText`, `ClickSpark`, and vertical `StepIndicator`), interactive scope switching (`perUser` / `perMachine`), disk capacity bar, live deployment telemetry, and one-click `ELEVATION_REQUIRED` UAC relaunch.
- **Renamed & Overhauled `futuristic-3d` -> `nebula-3d` Template**: Replaced `futuristic-3d` with `nebula-3d` (keeping `futuristic-3d`, `3d`, `gaming`, `three`, `nebula`, and `spatial` aliases in `tci init`) featuring an asymmetric obsidian spatial console alongside a custom GLSL volumetric plasma core, iridescent crystal shell, 3D installation progress halo, 1,200 spiral nebula particles, pointer drag-to-orbit + click shockwave physics, and Web Audio SFX.
- **GitHub Wiki & Documentation**: Published complete English beginner-friendly documentation to the GitHub Wiki (`Home`, `Data Flow & Sources`, `Components & Buttons Guide`, `Templates Showcase & Customization`, `SDK, API & Store Reference`, `Configuration, Signing & Build`).

### Security
- **Archive Trailing Dot/Space, Case-Collision & Ratio Bomb Guards**: Hardened `sanitize_archive_entry_path` against trailing dots/spaces (e.g. `.tci./manifest.json`) and ASCII control chars; added duplicate/case-insensitive path collision rejection in both TAR+Zstd and ZIP extractors (`seen_files_lower`) plus `check_compression_ratio` (`MAX_COMPRESSION_RATIO = 1000` for entries >= 1 MB).
- **Handle-Verified Rollback & Explicit Incomplete-Rollback Reporting**: Replaced raw rollback filesystem operations with `safe_open_read`, `safe_create_file`, and `safe_remove_dir_tree`, moved elevated `InstallTransaction` fallback backups to restricted-DACL `%ProgramData%\tci-tx-backup`, and surfaced partial rollback errors through `RollbackReport` / `ROLLBACK_INCOMPLETE`.
- **CSP, IPC Bounds, Release SBOM & Threat Model Docs**: Added `frame-src 'none'; form-action 'none';` to runtime/template CSPs, enforced payload bounds in `validate_install_options_bounds`, added CycloneDX 1.5 SBOM generation + SLSA attestation to `release.yml`, updated `serde_json` (`>= 1.0.156` / `RUSTSEC-2026-0659`), and expanded `SECURITY.md` with installer/uninstaller threat models and key rotation/revocation policies.

## [0.4.0] - 2026-12-17

### Added
- **Post-Quantum Hybrid SFX V4 (`TCI_SFX_V4` — Ed25519 + FIPS 204 ML-DSA-65)**:
  - Added fixed 216-byte `TCI_SFX_V4` footer alongside a canonical bounded `TCI_SIG4` TLV signature block (`<= 16 KB`) carrying both `SIG_ALG_ED25519 (1)` and `SIG_ALG_ML_DSA_65 (2)` entries (`ml-dsa 0.1.3` pure Rust in `packages/core`, `@noble/post-quantum 0.8.0` in `@tauri-custom-installer/cli`).
  - Both algorithms sign canonical `TCI_SFX_V4_SETUP` / `TCI_SFX_V4_UNINST` transcripts binding all section offsets/sizes, all 4 SHA-256 digests (`runtime`, `ui`, `payload`, `manifest`), and both public keys with strict **AND** semantics (verification fails if either signature is invalid or missing).
  - Upgraded `packages/core/build.rs` and `packages/cli/src/utils/sfx.ts` to emit a 97-byte `TCI_RUNTIME_PIN_RECORD` (`TCI_RTPIN_V2`) embedding `TCI_TRUSTED_PUBKEY_HEX`, `TCI_TRUSTED_PQ_PUBKEY_SHA256` (32-byte SHA-256 pin of the 1952-byte ML-DSA-65 public key), and `TCI_REQUIRE_HYBRID=1` downgrade protection (rejecting V1, V2, and classical-only V3 binaries when hybrid V4 is pinned).
  - Added `tci cert keygen --hybrid` storing ONLY the 32-byte ML-DSA-65 seed (`tci-signing-mldsa65.seed.hex`) and 32-byte pubkey digest (`tci-signing-mldsa65.pub.sha256`), plus automatic V4 Hybrid upgrading in `tci build` when an ML-DSA-65 seed is configured.
  - Updated `write_stripped_uninstaller` to preserve both Ed25519 and ML-DSA-65 uninstaller signatures, and added deterministic FIPS 204 ML-DSA-65 cross-implementation KAT + negative tamper/downgrade tests.
- **`cargo-fuzz` Fuzzing Suite**: Added excluded fuzzing workspace at `packages/core/fuzz/` with 4 targets (`fuzz_footer_and_sigblock`, `fuzz_path_sanitizer`, `fuzz_cert_parser`, `fuzz_archive_extractor`).

### Changed (Breaking Security Hardening)
- **Mandatory Release Ed25519 Signing & Unconditional V1/V2 Rejection**:
  - `packages/core/build.rs` fails closed on release builds missing a valid `TCI_TRUSTED_PUBKEY_HEX`, and `packages/core/src/footer.rs` (`enforce_footer_policy`) unconditionally rejects unsigned V1/V2 packages in both debug and release builds.
  - Removed `--allow-unpinned` from `tci build`; release builds require an Ed25519 signing key (`sign.ed25519PrivateKeyPath` or `TCI_SIGNING_PRIVATE_KEY`) and enforce `TCI_RUNTIME_PATH` publisher pin verification via `verifyRuntimeBinaryPin`.
- **Unified LIFO Transaction Rollback (`InstallTransaction`)**: Pre-install hooks, staged archive extraction, shortcuts, registry mutations, certificates, uninstaller creation, and post-install hooks execute inside one LIFO `InstallTransaction`, backing up pre-existing overwritten files and restoring them cleanly on error or drop.
- **Unsafe Process API Removal**: Removed legacy unscoped `kill_processes` and deprecated/routed `close_running_app_processes` strictly through directory-verified `close_running_app_processes_strict`.
- **Zero-Vulnerability Pure-Node ZIP & Rust Dependency Unification**:
  - Replaced `archiver` with a zero-dependency O(1)-memory streaming PKZIP DEFLATE writer (`packages/cli/src/utils/archiver.ts`) and bumped starter template `vite` to `^6.4.6` (0 vulnerabilities in `bun audit --audit-level=moderate`; minimum Node.js `>= 20.19.0`).
  - Unified `packages/core/Cargo.toml` on `sha2 = "0.11"` and `windows-sys = "0.61"`.

### Security
- **Debug-Only `TCI_DRY_RUN` Isolation**: Gated `registry::is_dry_run()` behind `#[cfg(debug_assertions)]` so release installers can never skip elevation or redirect writes to `tci-sandbox`.
- **`.tci` Archive Poisoning & Vendor Registry Hook Hardening**: `sanitize_archive_entry_path` rejects `.tci-backup`, `.tci-tx-backup`, and `.tci/*` metadata paths (allowing only staged `.tci/certs/<file>`); `is_allowed_hook_registry_key` enforces a vendor-namespace allow-list blocking `Microsoft`, `Classes\*\shell\open\command`, `Policies`, `Clients`, `Wow6432Node` root, `ODBC`, `Khronos`, and `tci-sandbox`.
- **Zero Production Unwraps, Narrowed CSP & Capabilities**: Enforced `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]` in `packages/core/src/lib.rs`, removed `'wasm-unsafe-eval'` from runtime/template CSPs, and narrowed Tauri capabilities from `core:default` to explicit `core:event:allow-listen` / `allow-unlisten` and `core:window` permissions.
- **Key Hygiene, Package Hygiene & CI/CD OIDC Hardening**: Added `validatePrivateKeyFileHygiene` (rejecting symlinks, non-files, and git-tracked signing secrets) + PFX `/p` CLI warning (`sign.command` / `certificateThumbprint` recommended); excluded AI docs, `fuzz/`, and `*.seed.hex` from npm tarballs; pinned all GitHub Actions to commit SHAs, scoped permissions per job, removed `NPM_TOKEN` in favor of OIDC Trusted Publishing, added `actions/attest-build-provenance`, and enforced `--frozen-lockfile` without `|| true`.

## [0.3.4] - 2026-12-07

### Added
- **Frameless Window Border Removal & Opt-In Frame (`ui.window.frame`)**: Added `packages/core/src/window.rs` using Windows DWM (`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE`) to remove the 1px white/grey outer border drawn by Windows 11 around frameless installer windows by default, while preserving rounded corners and drop shadow. Users can opt back into the native OS border by setting `ui.window.frame: true` in `tci.config.json` (persisted to `InstallManifest` so the uninstaller matches).
- **Automatic Setup & Uninstaller PE Icon Embedding**: `tci build` now embeds the application's `src-tauri/icons/icon.ico` directly into the standalone setup executable's PE icon resource (`resedit`, preserving resource ID `32512`), and propagates it to the native window/taskbar (`WM_SETICON`) as well as the stripped `uninstall.exe`.
- **Installer & Uninstaller UI App Logo (`/app-icon.png`)**: `tci build` now bundles the application's PNG icon as `/app-icon.png` inside `ui.zip`. Updated the React template's `TitleBar` and `UninstallView` with an `AppLogo` component that renders `/app-icon.png` with graceful fallback.
- **Valid Default Installer Icons**: Replaced 77-byte placeholder icon files across `packages/runtime/icons` and all 5 `templates/*/src-tauri/icons` directories with valid multi-size `.ico`, `.icns`, and `.png` assets generated by `scripts/gen-default-icons.mjs`.

## [0.3.3] - 2026-12-06

### Security
- **CodeQL Security Hardening (5/5 Alerts Resolved)**:
  - Eliminated polynomial ReDoS regexes (`js/polynomial-redos`) in `parseStructuredError` (`packages/client/src/api.ts`) and `MockInstallerDriver.validateInstallPath` (`packages/client/src/mock.ts`) by switching to linear O(n) string scanning.
  - Prevented potential secret exposure in build failure logs (`js/clear-text-logging`) in `signExecutableIfConfigured` (`packages/cli/src/commands/build.ts`) by removing `signPasswordEnv` interpolation from missing-env error strings.
  - Removed deprecated SHA-1 certificate hashing (`js/weak-cryptographic-algorithm`) from `packages/cli/src/commands/cert.ts`, standardizing exclusively on SHA-256 thumbprints.
  - Replaced single-pass regex HTML comment stripping (`js/incomplete-multi-character-sanitization`) in `packages/cli/src/utils/obfuscator.ts` with iterative zero-regex `stripHtmlComments()`.

### Fixed
- **Tauri CLI Auto-Resolution (`dev --tauri`, `check`, `build`)**: Added `resolveTauriCliCommand()` in `packages/cli/src/utils/exec.ts` supporting local `node_modules/.bin/tauri.exe` (Bun on Windows), `tauri.cmd` (npm/pnpm/yarn on Windows), POSIX `tauri`, global `PATH`, and `cargo tauri`, plus safe Windows `.cmd`/`.bat` handling in `tryExecOutput`. Fixed `tci dev --tauri`, `tci check`, and `tci build` failing or falsely reporting Tauri CLI missing in Bun/npm workspaces, and added clear `installer/node_modules` preflight diagnostics.
- **`tci init` Package Manager Alignment**: `syncInstallerMetadataAndSdk` now adapts `installer/src-tauri/tauri.conf.json` `beforeDevCommand` and `beforeBuildCommand` to the detected package manager (`bun`, `npm`, `pnpm`, `yarn`) so `tci dev --tauri` works out of the box across package managers.
- **`tci cert verify` X.509 Support**: `tci cert verify <target>` now verifies both SFX `.exe` footers/Ed25519 signatures and X.509 `.cer`/`.crt`/`.pem`/`.der` certificate SHA-256 thumbprints.
- **`tci winget` CLI Options & Config Aliases**: Fixed `-o` / `--out-dir` flag handling in `runWinget` (added `--out` and `--url`), and added backward-compatible aliases in `detectAppConfig` (`appName`, `appId`, `executableName`, `uiRoot`, `installMode`).
- **Root `package.json` & Subpackage MIT License Hygiene**: Pointed root `bin` entries to `packages/cli/bin/tci.js`, included `LICENSE` and `packages/core/build.rs` in root `files`, and added `LICENSE` files inside `packages/cli/` and `packages/client/` for npm tarballs.

### Documentation
- **Up-to-Date Setup & `bunx tci dev --tauri` Guides**: Rewrote setup walkthroughs across `README.md`, `docs/INTEGRATION_GUIDE.md`, `packages/cli/README.md`, `packages/client/README.md`, `packages/core/README.md`, and all 5 `templates/*/README.md` files with accurate dev ports (`1421`–`1424`), canonical `tci.config.json` schema, SFX V3 Ed25519 keygen/auto-pinning, `InstallerApi.startInstallation` / `process_ids` examples, and native `TCI_DRY_RUN=1` sandbox instructions.
- **Architecture, Registry, CI/CD & Security Policy Refresh**: Updated `SECURITY.md`, `docs/ARCHITECTURE.md`, `docs/WINDOWS_REGISTRY.md`, and `docs/CI_CD.md` for `>= 0.3.2`, Node 24 GitHub Actions (`checkout@v7`, `action-gh-release@v3`), `cargo audit` + `bun audit`, and npm Trusted Publishing (OIDC SLSA provenance).
- **LLM & AI Contributor Sync**: Updated `llms.txt`, `llms-full.txt`, `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/tauri-custom-installer.mdc`, `.github/copilot-instructions.md`, all 5 `.agents/skills/*/SKILL.md` skills, and all 3 `.claude/agents/*.md` subagent definitions to match the `v0.3.2+` SFX V3 architecture and security invariants.

## [0.3.2] - 2026-12-06

### Fixed
- **CLI Entrypoint Silent-Exit Fix (`bin/tci.js`)**: Invoked `createProgram().parse(process.argv)` explicitly in `packages/cli/bin/tci.js` instead of relying on `require.main === module` inside `dist/index.js`, fixing `npx @tauri-custom-installer/cli ...` and `tci ...` exiting with code 0 and no output.
- **CLI Manifest `bin` Normalization & End-to-End Tests**: Normalized `packages/cli/package.json` `bin` entries to `bin/tci.js` to avoid publish normalization warnings and added end-to-end tests executing `bin/tci.js --help`, `--version`, and `init --template svelte --yes`.

## [0.3.1] - 2026-12-06

### Security
- **ACL-Restricted Elevated Cleanup Worker & Executable Lock (`TCI-01`)**: Moved elevated `spawn_cleanup_worker` directories out of user-writable `%TEMP%` into `%ProgramData%\tci-cleanup` with atomic `CreateDirectoryW` + protected SDDL DACL (`SYSTEM` + `Administrators`), enforced `create_new(true)` (`FILE_FLAG_OPEN_REPARSE_POINT`) in `write_stripped_uninstaller`, stopped ignoring directory/copy errors, and held `VerifiedExecutableLock` (`FILE_SHARE_READ` without write/delete sharing) across `CreateProcessW`.
- **Eliminated `rundll32.exe` Binary Planting (`TCI-02`)**: Replaced `Command::new("rundll32")` in `open_external_url` with native Win32 `ShellExecuteW("open", ...)` guarded by `validate_external_url` (`http://`/`https://` only, strict length and control/delimiter character rejection).
- **Automatic Publisher Key Pinning & Strict V3 Policy (`TCI-03`)**: Added `packages/core/build.rs` compile-time validation of `TCI_TRUSTED_PUBKEY_HEX` and `TCI_REQUIRE_PINNED_V3=1`, enforced `enforce_footer_policy` across all SFX readers/writers, and updated `tci build` (`resolveAndValidateSigningKey`) to derive/verify the Ed25519 public key and automatically compile `installer/src-tauri` with `TCI_TRUSTED_PUBKEY_HEX` + `TCI_REQUIRE_PINNED_V3=1` (failing closed unless `--allow-unpinned` is passed).
- **Handle-Verified Filesystem & Hook TOCTOU Defenses (`TCI-04`)**: Added `safe_create_dir_all`, `safe_create_file`, `safe_open_read`, and `lock_verified_executable` in `safe_fs.rs`, and migrated TAR+Zstd/ZIP extraction (`extractor.rs`), `.tci/manifest.json` creation, `CopyFile` / `RunBundledExe` hooks, and `launch_installed_app` away from check-then-use path operations.
- **Handle-Retained Process Termination (`TCI-05`)**: Updated `close_running_app_processes_strict` in `process.rs` to retain opened process handles and re-verify image path + `GetProcessTimes` creation timestamps immediately prior to `TerminateProcess`, preventing Windows PID-reuse termination races.
- **Supply-Chain Dependency Upgrades**: Upgraded `zip` to `9.9.0` (eliminating 6 ZIP extraction/cloaking advisories), `ed25519-dalek` to `3.0.0` (`curve25519-dalek 5.1.0`), `cookie` to `0.18.3`, `url` to `2.5.9`, added `.cargo/audit.toml` for Linux-only GTK transitive advisory `RUSTSEC-2024-0429`, and added `"overrides": { "cross-spawn": "^7.1.2" }` in root `package.json`.

### Changed
- **Tauri v2 Updater Signature Compatibility (`TCI-06`)**: `latest.json` generation now reads/generates real `.sig` minisign signatures (`TAURI_SIGNING_PRIVATE_KEY`) via `resolveTauriUpdaterSignature` and records `sha256` separately instead of placing raw SHA-256 hex in the `signature` field.
- **Documentation & CI/Release Hardening (`TCI-07`)**: Updated `README.md`, `SECURITY.md`, `docs/ARCHITECTURE.md`, and `docs/INTEGRATION_GUIDE.md` to match 360-byte SFX V3 architecture and clarify SHA-256 CTR armoring as obfuscation rather than confidentiality encryption; fixed `ci.yml` (`cargo audit`, `bun audit`, subpackage `npm pack`) and `release.yml` (subpackage `.tgz` packing + OIDC/token publishing).

## [0.3.0] - 2026-12-02

### Security
- **SFX V3 Ed25519 Signed Manifest & Section Map (`TCI-01`)**: Added 360-byte `TCI_SFX_V3` footer with Ed25519 signatures over runtime digest, UI digest, payload digest, manifest digest, and all section offsets/sizes (`TCI_SFX_V3_SETUP` and `TCI_SFX_V3_UNINST`), plus optional compile-time public key pinning (`TCI_TRUSTED_PUBKEY_HEX`) and V3 payload-independent CTR armoring.
- **Strict Canonical Footer Bounds (`TCI-14`)**: `validate_footer_bounds` and `inspectSfxExecutable` now enforce contiguous, non-overlapping section offsets using checked arithmetic.
- **Uninstaller Ownership Verification (`TCI-02`)**: `resolve_authoritative_uninstall_dir` now requires `.tci/manifest.json` + matching `app_id` + executable ownership verification across all resolution sources and fails closed (`UNVERIFIED_TARGET`) when missing.
- **Handle-Verified Reparse-Point & TOCTOU Defenses (`TCI-03`)**: Added `safe_fs.rs` with ancestor junction checks and Windows `CreateFileW(FILE_FLAG_OPEN_REPARSE_POINT)` + `GetFinalPathNameByHandleW` + `SetFileInformationByHandle(FileDispositionInfo)` deletion across uninstaller, stale upgrade cleanup, hooks, and certificate loading.
- **Full-Lifecycle Installation Transaction (`TCI-04`)**: Added `transaction.rs` (`InstallTransaction`) and `StagedExtraction` with atomic `.tci/manifest.json` writes (`atomic_write_file`) so failures in uninstaller writing, shortcuts, registry, certificates, or required hooks roll back all side effects cleanly.
- **Release Fail-Closed Manifest & Payload Boundary (`TCI-05`)**: External/env/cwd manifest and payload fallbacks (`TCI_MANIFEST_PATH`, `installer.config.json`, `app_payload.*`) are gated behind `#[cfg(debug_assertions)]`; release builds refuse IPC metadata fallbacks.
- **Scope-Aware Registry Snapshots & Ownership Markers (`TCI-06`, `TCI-09`)**: Added `TciOwnerAppId` markers and pre-mutation `RegistrySnapshot` capture/restoration for `.ext` file associations, URL schemes, `App Paths`, and `Run` keys, strictly isolated to `perUser` (HKCU) or `perMachine` (HKLM).
- **Mandatory Certificate Thumbprint Pinning & Lifecycle (`TCI-07`, `TCI-08`)**: Disallowed unpinned certificate enrollment (`MISSING_THUMBPRINT`), added `allowRootCa` opt-in for the `Root` store, tracked `InstalledCertificateEntry` in `InstallManifest`, and added safe uninstall certificate removal (`removeOnUninstall`).
- **Pre-Flight Elevation & UAC Helper (`TCI-10`)**: `perMachine` installs now fail fast (`ELEVATION_REQUIRED`) before extraction when un-elevated; added `request_elevation` command via Win32 `ShellExecuteW("runas")` and exposed `InstallerApi.requestElevation()`.
- **Strict CSP Without `'unsafe-inline'` (`TCI-11`)**: Removed `'unsafe-inline'` from `script-src` across `packages/core/src/lib.rs`, `packages/runtime/tauri.conf.json`, and all 5 template configs; externalized `obfuscator.ts` runtime guard to `tci-guard.js`.
- **Authoritative Launch & Fail-Closed Process Scope (`TCI-15`, `TCI-16`)**: `launch_installed_app` and `kill_running` ignore untrusted IPC paths/PIDs and resolve targets strictly from verified installation state; `process.rs` fails closed when `install_dir` is missing or process image paths cannot be queried.
- **Declarative Hook Error Policies (`TCI-17`)**: Added `HookErrorPolicy` (`required` | `bestEffort`) and `expectedExitCodes` to `HookAction`; required hook failures now propagate errors and trigger full transaction rollback.

### Changed
- **CLI Direct Process Spawning (`TCI-12`)**: `exec.ts` resolves native Windows executables directly via `PATH`/`PATHEXT` and spawns with `shell: false`, using `cmd.exe` only for `.cmd`/`.bat` shims with metacharacter escaping.
- **Streaming TAR + Zstd Packager (`TCI-13`)**: `archiver.ts` now streams USTAR blocks via `createStreamingTarStream` and `pipeline` in O(1) memory instead of buffering the entire payload in RAM.
- **Package Exports & npmjs.com Readiness**: Added `"type": "module"` and fixed ESM `"exports"` in `@tauri-custom-installer/client`, added `"publishConfig": { "access": "public" }` across scoped packages, and synchronized all workspace versions (including `packages/runtime/tauri.conf.json`) to `0.3.0`.
- **CI/CD & Documentation**: Hardened `.github/workflows/ci.yml` (`clippy`, `rustsec/audit-check`, tarball checks) and `.github/workflows/release.yml` (tag parity, GitHub Release, and npmjs.com OIDC/`NPM_TOKEN` publishing). Added `llms.txt`, `llms-full.txt`, and `tci cert keygen`.

## [0.2.1] - 2026-11-15

### Added
- Windows certificate enrollment (`tci cert check|generate|verify`), `certs.rs` CryptoAPI integration, and `orchestrate.mjs` parity audits.

## [0.2.0] - 2026-11-01

### Added
- Initial SFX V2 SHA-256 CTR armoring, `.tar.zst` streaming extractor, and React/Three.js/Svelte/Vue/Vanilla templates.
