# Integration Guide

Integrate `tauri-custom-installer` into any **Tauri v2** desktop repository in minutes. Both **Bun** (recommended for speed) and **npm / pnpm / yarn** are supported.

## 1. Prerequisites

- **Bun** `>= 1.1` or **Node.js** `>= 20.19.0`
- **Rust** toolchain (`rustc`, `cargo`) + Windows MSVC Build Tools
- **Tauri v2 CLI**: `@tauri-apps/cli` (`bun add -d @tauri-apps/cli` / `npm install -D @tauri-apps/cli`) or `cargo-tauri` (`cargo install tauri-cli`) — required for `tci dev --tauri` and compiling your main Tauri binary
- **Optional (Authenticode signing)**: Windows SDK containing `signtool.exe`

Validate your local environment at any time:

```bash
bunx @tauri-custom-installer/cli@latest check
# or:
npx @tauri-custom-installer/cli@latest check
```

## 2. Install CLI & Scaffold an Installer UI

Inside your Tauri v2 project root, install the CLI as a devDependency (so `bunx tci ...` / `npx tci ...` resolves locally) and initialize one of the five supported templates (`react`, `nebula-3d`, `svelte`, `vue`, or `vanilla`):

```bash
# Install CLI locally (recommended)
bun add -d @tauri-custom-installer/cli@latest
# or: npm install -D @tauri-custom-installer/cli@latest

# Scaffold template (example: Svelte 5)
bunx tci init --template svelte

# Other templates:
# bunx tci init --template react          # default
# bunx tci init --template nebula-3d     # aliases: 3d, nebula, spatial, three, futuristic-3d
# bunx tci init --template vue
# bunx tci init --template vanilla
```

This creates:
- `./installer/` (customizable Vite UI app, `src/installer.config.json`, `src-tauri/` configured for your package manager, and `AGENTS.md`)
- `./tci.config.json` (authoritative production installer configuration)
- Root `package.json` scripts (`installer:dev`, `installer:build`, `installer:upgrade`, `installer:clean`)
- Safe `.gitignore` entries (`certs/`, `*.pfx`, `*.p12`, `*.key`, `*.key.pem`, `*.seed.hex`, `.tci/`, `installer/.payload_staging/`, `installer/src-tauri/payload/`)

Then install the installer UI dependencies:

```bash
cd installer
bun install   # or: npm install
cd ..
```

## 3. Configure `tci.config.json`

Edit `tci.config.json` to customize metadata, install scope, bundled certificates, UI obfuscation, Ed25519 SFX V3 signing, and Authenticode code signing:

```jsonc
{
  "template": "svelte",
  "productName": "Acme Studio",
  "identifier": "com.acme.studio",
  "version": "1.2.0",
  "publisher": "Acme Software Inc.",
  "mainBinaryName": "acme-studio.exe",
  "obfuscate": true,
  "ui": {
    "root": "./installer",
    "outDir": "./installer/dist"
  },
  "install": {
    "mode": "perUser", // "perUser" | "perMachine" | "both"
    "shortcuts": {
      "desktop": true,
      "startMenu": true,
      "startMenuFolder": "Acme"
    },
    "autostart": "ask", // "ask" | "always" | "never"
    "runAfterInstall": true,
    "addToPath": false
  },
  "compression": "zstd", // "zstd" | "zip"
  "certificates": [
    {
      "path": "./certs/acme-ca.cer",
      "store": "TrustedPublisher",
      "scope": "currentUser",
      "sha256Thumbprint": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "removeOnUninstall": true,
      "allowRootCa": false
    }
  ],
  "sign": {
    "pfxPath": "./certs/codesign.pfx",
    "passwordEnv": "TCI_PFX_PASSWORD",
    "timestampUrl": "http://timestamp.digicert.com",
    "ed25519PrivateKeyPath": "./certs/tci-signing.key.pem",
    "ed25519PrivateKeyEnv": "TCI_SIGNING_PRIVATE_KEY",
    "ed25519PublicKeyHex": "64-hex-chars-from-tci-cert-keygen"
  },
  "output": "./dist"
}
```

### Configuration Tips
- **`obfuscate`**: Defaults to `true` on release builds (`tci build`). Removes sourcemaps, strips comments, externalizes the strict-CSP guard (`tci-guard.js`), encodes JS strings, and enables SHA-256 CTR SFX armoring *(obfuscation, not confidentiality encryption — never store secrets in UI bundles or manifests)*.
- **`certificates`**: Bundles `.cer` / `.crt` files into `.tci/certs/` and installs them natively via Win32 CryptoAPI (`Root`, `TrustedPublisher`, `CA`, or `My`). A 64-character `sha256Thumbprint` pin is **mandatory** in release builds (`MISSING_THUMBPRINT` otherwise), and `store: "Root"` requires `"allowRootCa": true`.
- **SFX V3 (Ed25519) & V4 Hybrid PQ (Ed25519 + ML-DSA-65) Pinning**: `tci init` automatically generates Hybrid V4 signing keys in `./certs/` and configures `tci.config.json` `sign` (pass `--no-keygen` to skip, or `tci cert keygen [--hybrid] --force` to rotate keys; `tci build --auto-keygen` also auto-provisions if needed). Release builds require an Ed25519 key; `tci build` compiles `installer/src-tauri` with `TCI_TRUSTED_PUBKEY_HEX` + `TCI_REQUIRE_PINNED_V3=1` (plus `TCI_TRUSTED_PQ_PUBKEY_SHA256` + `TCI_REQUIRE_HYBRID=1` when hybrid is configured), and verifies `TCI_RUNTIME_PATH` before assembly. Unsigned V1/V2 packages and unpinned release runtimes are rejected.
- **Certificate Helpers**: Run `bunx tci cert check` for `signtool.exe`, `bunx tci cert generate --write-config` for local self-signed `.cer` + `.key.pem` test certs auto-wired into `certificates[]`, `bunx tci cert keygen [--hybrid] [--force]` for SFX V3/V4 keys (auto-written to `tci.config.json` unless `--no-write-config`), or `bunx tci cert verify <cert.cer | setup.exe>` to inspect SHA-256 thumbprints and SFX signatures. All workspace commands also auto-resolve parent `tci.config.json` if run inside `./installer/`.

## 4. Develop & Test Your Installer UI

### Option A: Browser HMR Simulator (Fastest)

```bash
bunx tci dev
# or: npx tci dev
```

Open your template's local dev server (`react` / `nebula-3d`: `:1421`, `vanilla`: `:1422`, `svelte`: `:1423`, `vue`: `:1424`) and exercise every workflow with query parameters:
- `?scenario=success`
- `?scenario=app_running`
- `?scenario=already_installed_upgrade`
- `?scenario=insufficient_space`
- `?scenario=uninstall`

### Option B: Native Windows Sandbox Window (`bunx tci dev --tauri`)

Preview the real native frameless Tauri v2 installer window with live Rust IPC and hot-reloading UI:

```bash
bunx tci dev --tauri
# or: npx tci dev --tauri
```

- Automatically discovers your local `@tauri-apps/cli` (`node_modules/.bin/tauri.exe` on Bun, `tauri.cmd` on npm/pnpm/yarn), global `tauri`, or `cargo tauri`.
- Runs with **`TCI_DRY_RUN=1`**, isolating Windows Registry writes under `HKCU\Software\tci-sandbox\...` and running certificate store checks in safe no-op mode.
- Make sure `cd installer && bun install` (or `npm install`) has already been run before launching `--tauri`.

## 5. Build, Verify, Sign & Clean Up

Compile your Tauri application, stage payloads, obfuscate UI assets, and emit `dist/<AppName>-Setup-<version>-<arch>.exe`:

```bash
bunx tci build
# Verify SFX V3 Ed25519 signature, runtime SHA-256, and Authenticode trailer:
bunx tci cert verify dist/<AppName>-Setup-<version>-x64.exe
```

If `bundle.createUpdaterArtifacts: true` is enabled in `src-tauri/tauri.conf.json`, set `TAURI_SIGNING_PRIVATE_KEY` (Tauri minisign key) so `tci build` generates a valid `.sig` signature in `dist/latest.json` alongside `sha256`.

Generate WinGet manifests if publishing to `winget-pkgs`:

```bash
bunx tci winget -o ./winget --url https://github.com/your-org/your-app/releases/download/v1.2.0/Acme-Studio-Setup-1.2.0-x64.exe
```

Clean intermediate build/staging folders or upgrade workspace metadata/SDK later:

```bash
bunx tci clean
bunx tci upgrade
```
