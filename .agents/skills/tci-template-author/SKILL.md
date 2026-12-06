---
name: tci-template-author
description: Guides creation and maintenance of Tauri Custom Installer UI templates using @tauri-custom-installer/client, WebGL/tci:// CSP compatibility, CLI registration, and template parity checks. Use when adding a new framework template or updating an existing template UI.
---

# Authoring TCI UI Templates

Each directory under `templates/<name>` is a standalone Vite + TypeScript frontend paired with a lightweight Tauri v2 shell (`src-tauri/`) compiled against `tauri-custom-installer-core`.

## Required Files

```text
templates/<name>/
├── README.md                   # Quick Start (browser dev + `bunx tci dev --tauri` + build), dev port, architecture
├── index.html
├── package.json
├── vite.config.ts              # Fixed unique localhost dev port (react/3d: 1421, vanilla: 1422, svelte: 1423, vue: 1424)
├── src/
│   ├── installer.config.json   # Default UI config overwritten during `tci init` / `tci build`
│   └── ...                     # Framework UI entry (App.tsx, App.svelte, App.vue, main.ts, etc.)
└── src-tauri/
    ├── Cargo.toml              # Depends on `tauri-custom-installer-core` at `../../../packages/core`
    ├── build.rs                # Creates placeholder dist/index.html & payload/app_payload.zip for workspace checks
    ├── capabilities/default.json
    ├── icons/
    ├── src/main.rs             # Calls `tauri_custom_installer_core::register(tauri::Builder::default())`
    └── tauri.conf.json         # `bundle.active = false`, strict CSP (no `script-src 'unsafe-inline'`), matching `devUrl`
```

## Mandatory UI & SDK Contract

Use `InstallerApi` (or `createInstallerStore` / framework hooks) from `@tauri-custom-installer/client`:
1. **System initialization**: Call `InstallerApi.getSystemInfo(appName, appId, requiredBytes)` on mount to obtain `default_install_path`, `is_uninstall_mode`, `existing_version`, `is_elevated`, `manifest`, and free disk space.
2. **Path selection & validation**: Pass `appName` to `InstallerApi.selectFolder(currentPath, appName)` so non-empty folders auto-append the application folder cleanly, and call `InstallerApi.validateInstallPath(installDir, requiredBytes)` on mount and path edits before allowing installation.
3. **Running process guard**: Before starting installation, call `InstallerApi.checkRunning(executableName, installDir)`, store `running.process_ids`, and prompt/call `InstallerApi.killRunning(running.process_ids, executableName, installDir)` if active.
4. **Elevation, error handling & uninstall mode**: Wrap `InstallerApi.startInstallation(...)` and `InstallerApi.startUninstallation(...)` in `try/catch`, inspect `parseStructuredError(err)` (offering `InstallerApi.requestElevation()` on `ELEVATION_REQUIRED`), and render actionable errors in the UI instead of hanging in a spinner state.

## `tci://` Protocol, Strict CSP & Media/3D Templates

When a Single-File SFX executable runs in production, UI assets are served from an appended `ui.zip` via the custom `tci://` URI scheme (`packages/core/src/lib.rs`).
- **Strict CSP**: Never add `'unsafe-inline'` to `script-src` in `src-tauri/tauri.conf.json` or inline `<script>` blocks in `index.html`. Release obfuscation externalizes its guard to `tci-guard.js`.
- Supported MIME types include `.html`, `.js`, `.mjs`, `.css`, `.json`, `.wasm`, `.glb`, `.gltf`, `.svg`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.ico`, `.woff`, `.woff2`, `.ttf`, `.otf`, `.mp3`, `.wav`, and `.ogg`.
- Relative URLs from bundled Vite assets (`assets/...`) work directly under `tci://`. Keep `base: './'` or default relative Vite asset paths.
- WebGL, Three.js shaders, Wasm (`'wasm-unsafe-eval'`), `blob:` workers, and Web Audio synthesis are permitted under the built-in CSP.

## Testing a Template Locally

- Browser HMR preview: `bunx tci dev` (or `cd installer && bun run dev`) with `?scenario=success|app_running|already_installed_upgrade|insufficient_space|uninstall`.
- Native Windows dry-run sandbox: `bunx tci dev --tauri` (sets `TCI_DRY_RUN=1` -> `HKCU\Software\tci-sandbox\...`; `tci init` automatically adapts `beforeDevCommand` / `beforeBuildCommand` to the project's package manager).

## Registering a New Template

1. Add the template folder under `templates/<name>` with a dedicated dev port in `vite.config.ts` and matching `build.devUrl` in `src-tauri/tauri.conf.json`, then run `npm run orchestrate:sync` to align versions and repo URLs.
2. Register `<name>` in `AVAILABLE_TEMPLATES` inside `packages/cli/src/commands/init.ts` (and prompt label in `runInit`).
3. Add a build step for `templates/<name>` in `.github/workflows/ci.yml` and list the template in `README.md`, `llms.txt`, and `llms-full.txt`.
4. Run `npm run orchestrate` to confirm template parity, strict CSP, CI hygiene, and `npm pack --dry-run` compliance.
