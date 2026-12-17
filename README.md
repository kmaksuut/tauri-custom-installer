# Tauri Custom Installer (`tci`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Security Policy](https://img.shields.io/badge/Security-Policy-green.svg)](./SECURITY.md)
[![Wiki](https://img.shields.io/badge/Docs-GitHub%20Wiki-cyan.svg)](https://github.com/kmaksuut/tauri-custom-installer/wiki)
[![LLMs](https://img.shields.io/badge/AI-llms.txt-purple.svg)](./llms.txt)

Build fast, customizable, web-powered **Windows Self-Extracting (SFX V3 / Hybrid Post-Quantum V4) installers** for **Tauri v2** applications—without NSIS, Inno Setup, or WebView bootstrapper bloat.

> [!NOTE]
> `tauri-custom-installer` (`v0.4.0+`) replaces legacy script-based installers with a compact Tauri v2 SFX runtime stub (`tci-runtime.exe`), streaming `.tar.zst` / `.zip` decompression, native Win32 OS integration (zero runtime PowerShell/shell-outs), strict-CSP release UI obfuscation, **mandatory release Ed25519 signing (SFX V3)** or **Hybrid Ed25519 + FIPS 204 ML-DSA-65 post-quantum signing (SFX V4)**, SHA-256 CTR armoring, unified LIFO transactional rollback, and browser-based hot-reload previewing.

<p align="center">
  <img src="./assets/tci1.png" alt="Tauri Custom Installer Welcome Screen" width="48%" />
  &nbsp;
  <img src="./assets/tci2.png" alt="Tauri Custom Installer Progress View" width="48%" />
</p>

---

## ⚡ The Mental Model: How It Works

Traditional installers run rigid 1990s scripts (NSIS) or download massive 100MB+ Chromium runtimes. `tauri-custom-installer` packages everything into **a single standalone `.exe`** with zero external dependencies:

```text
+---------------------------------------------------------------------------------------------------+
|                                      YourApp-Setup.exe                                            |
+---------------------------------------------------------------------------------------------------+
| [1] tci-runtime.exe (Lightweight Tauri v2 Rust stub with embedded 97-byte TCI_RUNTIME_PIN_RECORD) |
| [2] ui.zip          (Compiled Svelte/React/Vue/3D wizard — SHA-256 CTR armored)                   |
| [3] payload archive (Compressed application files: .tar.zst or .zip)                              |
| [4] manifest.json   (Authoritative app metadata & registry hooks — SHA-256 CTR armored)           |
| [5] [V4 only]       (Bounded <= 16 KB TCI_SIG4 TLV block: Ed25519 + ML-DSA-65 pubkeys & sigs)     |
| [6] Footer          (216-byte TCI_SFX_V4 or 360-byte TCI_SFX_V3 footer — V1/V2 rejected)          |
| [7] [Optional]      (Appended Authenticode PKCS#7 code signature from signtool.exe)               |
+---------------------------------------------------------------------------------------------------+
```

### What happens when the user double-clicks `YourApp-Setup.exe`?
1. **Instant Launch**: `tci-runtime.exe` starts immediately and scans its own binary backwards to locate the `TCI_SFX_V4` (216-byte) or `TCI_SFX_V3` (360-byte) footer (`enforce_footer_policy` unconditionally rejects unsigned V1/V2 packages, and `TCI_REQUIRE_HYBRID=1` rejects classical-only V3 downgrades).
2. **Integrity & In-Memory Unarmoring**: `tci-runtime.exe` verifies the runtime digest, compile-time pinned publisher key (`TCI_TRUSTED_PUBKEY_HEX`, plus `TCI_TRUSTED_PQ_PUBKEY_SHA256` for V4 Hybrid with strict Ed25519 **AND** FIPS 204 ML-DSA-65 verification), then unarmors `ui.zip` and `manifest.json` in RAM via SHA-256 CTR. *(Note: SHA-256 CTR armoring is an obfuscation/packaging transform, **not** confidentiality encryption — never embed secrets, API keys, or private keys in UI bundles or manifests.)*
3. **Embedded Custom Protocol**: The installer UI loads over `tci://localhost/` directly from RAM without touching the hard drive.
4. **Authoritative Trust Boundary**: Rust core enforces all security invariants. Malicious frontend IPC tampering cannot alter installation targets or registry keys.
5. **Streaming Zero-Copy Extraction**: Gigabytes of files decompress in streaming chunks ($O(1)$ RAM usage) with automatic transactional rollback on error.
6. **Zero Shell-Out Windows Integration**: Desktop shortcuts (`IShellLinkW`), directory dialogs (`IFileOpenDialog`), UAC elevation & external links (`ShellExecuteW`), certificate store enrollment (`CryptoAPI`), and Add/Remove Programs registry entries execute natively without spawning `powershell.exe`, `cmd.exe`, `certutil.exe`, or `rundll32.exe`.
7. **Clean Uninstaller**: Writes `<install_dir>\uninstall.exe` without copying the payload, preserving the custom UI for seamless uninstallation and delayed self-deletion.

---

## 🎨 Pick Your UI Template

Run `init` inside your Tauri v2 project and pick the framework you love:

| Template | Alias(es) | Framework Stack | Features | Guide |
| --- | --- | --- | --- | --- |
| `react` *(default)* | — | React 19 + Tailwind CSS | ReactBits-inspired `ElectricBorder`, `SpotlightCard`, `AuroraBackground`, `ClickSpark`, step sidebar | [React Guide](./templates/react/README.md) |
| `nebula-3d` | `3d`, `nebula`, `spatial`, `gaming`, `three`, `threejs`, `futuristic-3d` | Three.js Shaders + WebGL + React | GLSL volumetric plasma core, iridescent crystal, 3D progress arc, Web Audio SFX, fallback guard | [Nebula 3D Guide](./templates/nebula-3d/README.md) |
| `svelte` | — | **Svelte 5 Runes** (`$state`) | Ultra-light reactive wizard, minimal bundle size | [Svelte Guide](./templates/svelte/README.md) |
| `vue` | — | Vue 3 Composition API | `<script setup lang="ts">`, Vue reactivity | [Vue Guide](./templates/vue/README.md) |
| `vanilla` | — | Zero-Framework HTML/CSS/TS | Smallest possible binary footprint | [Vanilla Guide](./templates/vanilla/README.md) |

---

## 🚀 Step-by-Step: Adding to an Existing Tauri v2 Project

`tauri-custom-installer` has first-class support for **Bun**, **npm**, **pnpm**, and **yarn**. Bun delivers sub-second scaffolding and bundling.

### Prerequisites

- **Bun** `>= 1.1` or **Node.js** `>= 20.19.0`
- **Rust** toolchain (`rustc`, `cargo`) + Windows MSVC Build Tools
- **Tauri v2 CLI**: `@tauri-apps/cli` in your project (`bun add -d @tauri-apps/cli` / `npm install -D @tauri-apps/cli`) **or** `cargo-tauri` (`cargo install tauri-cli`) — required for `tci dev --tauri` and full app builds
- **Optional (Authenticode signing)**: Windows SDK containing `signtool.exe`

### Step 1: Install CLI & Scaffold Installer UI (Example: Svelte Template)

Run from your Tauri v2 project root:

```bash
# Recommended: add the CLI to your project devDependencies so `bunx tci ...` works reliably
bun add -d @tauri-custom-installer/cli@latest
# or with npm:
# npm install -D @tauri-custom-installer/cli@latest

# Scaffold the installer UI (example: Svelte 5)
bunx @tauri-custom-installer/cli@latest init --template svelte

# Or using npx:
npx @tauri-custom-installer/cli@latest init --template svelte

# Other templates (react [default], nebula-3d / 3d, vue, vanilla):
# bunx @tauri-custom-installer/cli@latest init --template nebula-3d
# bunx @tauri-custom-installer/cli@latest init --template react
```

This command automatically:
- Creates an `./installer` folder with your chosen template (including `src-tauri/` wired to `tauri-custom-installer-core`).
- Generates `tci.config.json` in your project root and adapts `beforeDevCommand` / `beforeBuildCommand` to your package manager (`bun`, `npm`, `pnpm`, or `yarn`).
- Adds `installer:dev`, `installer:build`, `installer:upgrade`, and `installer:clean` helper scripts to your root `package.json`.
- Updates `.gitignore` to prevent secret leaks (`certs/`, `*.pfx`, `*.p12`, `*.key`, `*.key.pem`, `*.seed.hex`, `.tci/`, `.payload_staging/`).

### Step 2: Install Installer Dependencies & Check Environment

```bash
# 1. Install the installer frontend dependencies
cd installer
bun install      # or: npm install
cd ..

# 2. Verify toolchain, Tauri CLI, runtime stub, and config sync
bunx tci check   # or: npx tci check
```

### Step 3: Develop & Preview (Browser HMR or Native `--tauri` Sandbox)

#### Option A: Browser HMR Preview (Fastest UI iteration)

```bash
# From your project root:
bunx tci dev            # or: bun run installer:dev / npx tci dev
```

Open your template's local Vite URL and append `?scenario=<name>` to test every edge case without compiling Rust:
- **Template dev ports**: `react` & `nebula-3d` → `http://localhost:1421`, `vanilla` → `http://localhost:1422`, `svelte` → `http://localhost:1423`, `vue` → `http://localhost:1424`.
- `?scenario=success` — Normal clean install flow.
- `?scenario=app_running` — App process currently running; tests PID termination prompt.
- `?scenario=already_installed_upgrade` — Existing installation detected; upgrade flow.
- `?scenario=insufficient_space` — Simulates disk space failure.
- `?scenario=uninstall` — Previews the uninstaller view.

#### Option B: Native Windows Sandbox Mode (`bunx tci dev --tauri`)

To preview the **real frameless native Windows installer window** with live Rust IPC and HMR:

```bash
# From your project root (requires @tauri-apps/cli or cargo-tauri + installer/node_modules):
bunx tci dev --tauri
# or with npm:
npx tci dev --tauri
```

What `tci dev --tauri` does automatically:
1. Checks that `./installer/node_modules` is installed and resolves your Tauri CLI automatically (`node_modules/.bin/tauri.exe` from Bun, `tauri.cmd` from npm/pnpm/yarn, global `tauri`, or `cargo tauri`).
2. Starts Vite in `./installer` for instant frontend hot-reload and compiles `./installer/src-tauri` (first run builds Rust dependencies; subsequent runs reuse incremental artifacts).
3. Sets **`TCI_DRY_RUN=1` (Safe Sandbox Mode)** so:
   - All Windows Registry writes are redirected to `HKCU\Software\tci-sandbox\...` instead of touching real Add/Remove Programs or `Run` keys.
   - Bundled CryptoAPI certificate enrollment runs format/thumbprint verification as a safe no-op without modifying Windows certificate stores.

### Step 4: Signing Keys (Automatic!) & Build (`-Setup.exe`)

Release builds **require** a publisher signing keypair so `tci-runtime` cryptographically verifies your manifest, UI, and payload sections before opening the window.

`tci init` already generates a **Hybrid Post-Quantum SFX V4 (Ed25519 + FIPS 204 ML-DSA-65)** keypair in `./certs/`, adds secrets to `.gitignore`, and writes the `"sign"` block into `tci.config.json` automatically! *(If keys are ever missing during a local `tci build`, `tci build` auto-provisions them into `./certs/` too — pass `--auto-keygen` in automated pipelines or set env vars in CI.)*

To generate, rotate, or customize signing keys manually:

```bash
# Generate Hybrid V4 (Ed25519 + 32-byte ML-DSA-65 seed) and auto-update tci.config.json `sign`:
bunx tci cert keygen --hybrid --force

# Or generate Classical V3 (Ed25519 only) and auto-update tci.config.json `sign`:
bunx tci cert keygen --force

# Skip touching tci.config.json when printing env secrets for CI:
bunx tci cert keygen --hybrid --no-write-config
```

In CI/CD, keep private keys out of git and supply them via environment variables:

```powershell
# PowerShell:
$env:TCI_SIGNING_PRIVATE_KEY = Get-Content -Raw ./certs/tci-signing.key.pem
$env:TCI_SIGNING_MLDSA65_SEED = (Get-Content -Raw ./certs/tci-signing-mldsa65.seed.hex).Trim()
```

Now build the standalone Windows installer (works from either the project root or inside `./installer`):

```bash
# Using Bun:
bunx tci build            # or: bun run installer:build

# Using npm / npx:
npx tci build             # or: npm run installer:build

# Verify the resulting SFX V3/V4 signature, runtime pin, hashes, and Authenticode layout:
bunx tci cert verify dist/<AppName>-Setup-<version>-x64.exe
```

`tci build` derives your public key(s) and automatically compiles `installer/src-tauri` with `TCI_TRUSTED_PUBKEY_HEX` + `TCI_REQUIRE_PINNED_V3=1` (and `TCI_TRUSTED_PQ_PUBKEY_SHA256` + `TCI_REQUIRE_HYBRID=1` when using hybrid keys, also verifying any `TCI_RUNTIME_PATH` binary). Unpinned release runtimes and unsigned V1/V2 packages are prohibited. Output artifacts are written to `dist/<AppName>-Setup-<version>-<arch>.exe`.

---

## 🔐 Certificates & Code Signing: Complete Guide

There are **two completely different certificate workflows** in Windows installer development. Developers frequently confuse them, but `tauri-custom-installer` handles both natively with zero shell-outs and strict security boundaries:

```text
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ Workflow 1: Authenticode Code Signing (Signs the Setup.exe binary)                      │
│   • Purpose: Eliminates Windows SmartScreen warnings ("Unknown Publisher").            │
│   • Mechanism: Uses signtool.exe via tci.config.json `sign` configuration.              │
│   • Result: The output YourApp-Setup.exe carries an Authenticode PKCS#7 signature.      │
└─────────────────────────────────────────────────────────────────────────────────────────┘
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ Workflow 2: Windows Certificate Store Enrollment (Bundling & Installing CA certs)       │
│   • Purpose: Installs private Root CAs or publisher certificates on the user's PC.      │
│   • Mechanism: Native Win32 CryptoAPI via tci.config.json `certificates` array.         │
│   • Result: Target machine trusts your internal API, driver, or enterprise PKI.        │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

### Recommended Project Directory Structure

Store all certificate assets inside a dedicated `./certs` folder in your project root:

```text
my-tauri-app/
├── certs/
│   ├── codesign.pfx           # Code signing certificate (NEVER committed to git!)
│   ├── codesign.cer           # Public code signing certificate
│   └── enterprise-root-ca.cer # CA certificate to be installed into target Windows store
├── installer/                 # Svelte / React / Vue installer UI
├── src-tauri/                 # Tauri v2 backend
├── tci.config.json            # Authoritative configuration linking to ./certs
└── .gitignore                 # Automatically ignores certs/, *.pfx, *.key, etc.
```

> [!CAUTION]
> **Secret Hygiene**: `npx tci init` automatically adds `certs/`, `*.pfx`, `*.p12`, `*.key`, and `.tci/` to your `.gitignore`. Never commit private keys or `.pfx` files to version control!

---

### Workflow 1: Code Signing Your Installer (`Setup.exe`)

Code signing proves your application's authenticity and prevents Windows SmartScreen from displaying the blue *"Windows protected your PC / Unknown Publisher"* prompt.

#### Method A: Local Development & Testing (Self-Signed Certificate)
1. **Verify `signtool.exe` availability:**
   ```bash
   bunx tci cert check
   ```
   *(Locates `signtool.exe` in Windows Kits 10/11 automatically).*

2. **Generate a local test `.pfx` for `signtool.exe` (Windows PowerShell):**
   ```powershell
   $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=My Dev Certificate" -CertStoreLocation Cert:\CurrentUser\My
   $pwd = ConvertTo-SecureString -String "dev-password" -Force -AsPlainText
   New-Item -ItemType Directory -Force -Path ./certs | Out-Null
   Export-PfxCertificate -Cert $cert -FilePath ./certs/dev-cert.pfx -Password $pwd
   ```
   *(For testing Workflow 2 bundled X.509 `.cer` enrollment without PowerShell/OpenSSL, run `bunx tci cert generate --out-dir ./certs --subject "My Dev Cert"`, which emits a DER `.cer` + PKCS#8 `.key.pem` using Node built-in `crypto`.)*

3. **Configure `tci.config.json`:**
   ```jsonc
   {
     "sign": {
       "pfxPath": "./certs/dev-cert.pfx",
       "passwordEnv": "TCI_PFX_PASSWORD", // Reads password safely from environment variable
       "timestampUrl": "http://timestamp.digicert.com"
     }
   }
   ```

4. **Set environment variable and build:**
   ```powershell
   # Windows PowerShell
   $env:TCI_PFX_PASSWORD = "dev-password"
   bunx tci build
   ```

#### Method B: Production Signing with Hardware Token / Store Thumbprint (EV Cert)
If using an Extended Validation (EV) certificate, YubiKey, or Windows Certificate Store token:
```jsonc
{
  "sign": {
    "certificateThumbprint": "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    "timestampUrl": "http://timestamp.digicert.com"
  }
}
```

#### Method C: GitHub Actions CI/CD Signing
In your CI/CD pipeline, encode your PFX file as a Base64 GitHub Secret (`CERT_PFX_BASE64`) and pass the password as `CERT_PASSWORD`:
```yaml
- name: Decode Code Signing Certificate
  shell: pwsh
  run: |
    [System.IO.File]::WriteAllBytes("./certs/codesign.pfx", [System.Convert]::FromBase64String("${{ secrets.CERT_PFX_BASE64 }}"))

- name: Build and Sign Installer
  shell: pwsh
  env:
    TCI_PFX_PASSWORD: ${{ secrets.CERT_PASSWORD }}
  run: npx @tauri-custom-installer/cli build
```

> [!NOTE]
> **Authenticode Coexistence Guarantee**: When `signtool.exe` signs the executable, it appends an Authenticode `WIN_CERTIFICATE` structure at the end of the PE file. `packages/core` features an Authenticode-tolerant footer scanner that scans backwards across the signature trailer, guaranteeing that code signing will **never** corrupt the SFX archive or payload integrity.

---

### Workflow 2: Bundling & Installing Certificates into the User's Windows Store

If your application requires target Windows machines to trust an internal CA, localhost HTTPS proxy certificate, or enterprise root certificate:

1. **Obtain your public certificate** (`.cer` or `.crt` in DER or PEM format). Place it in `./certs/my-root-ca.cer`.

2. **Inspect and verify its SHA-256 thumbprint:**
   ```bash
   bunx tci cert verify ./certs/my-root-ca.cer
   # (or: bunx tci cert check ./certs/my-root-ca.cer)
   ```
   *Output example:*
   ```text
   ✔ Certificate verified: ./certs/my-root-ca.cer
     Subject:            CN=Acme Internal Root CA, O=Acme Corp
     Format:             DER X.509
     SHA-256 Thumbprint: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
   ```

3. **Declare it in `tci.config.json`:**
   ```jsonc
   {
     "certificates": [
       {
         "path": "./certs/my-root-ca.cer",
         "store": "TrustedPublisher", // Options: "Root" | "TrustedPublisher" | "CA" | "My"
         "scope": "currentUser",      // "currentUser" (No UAC prompt) or "localMachine" (Requires Admin)
         "sha256Thumbprint": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
         "removeOnUninstall": true,   // Optional: remove enrolled cert on uninstall
         "allowRootCa": false         // Required to be true only when store === "Root"
       }
     ]
   }
   ```

#### How the Bundled Installation Works:
1. **At Build Time (`tci build`)**: The CLI parses the certificate, **requires** a 64-character `sha256Thumbprint` pin on release builds (`MISSING_THUMBPRINT` if omitted), verifies the digest matches, stages it into `.tci/certs/`, and embeds it into the armored SFX `manifest.json`.
2. **At Install Time (on the target PC)**: Rust core (`packages/core/src/certs.rs`):
   - Re-verifies the certificate's ASN.1 DER structure and pinned SHA-256 thumbprint via handle-verified `safe_open_read`.
   - Rejects any file path attempting path traversal (`..`) or NTFS junction/symlink escapes.
   - Enrolls the certificate directly via native Win32 CryptoAPI functions (`CertOpenStore` and `CertAddEncodedCertificateToStore`).
   - Spawns **zero** subprocesses (`powershell.exe` or `certutil.exe` are never used).
   - In dry-run mode (`TCI_DRY_RUN=1`), validation passes while system stores remain untouched.

---

## 🛠️ CLI Command Cheatsheet

| Command | Alias | What It Does |
| --- | --- | --- |
| `tci init [-t template] [-m mode] [--no-keygen] [--no-hybrid] [-y] [-f]` | — | Scaffold installer UI, `tci.config.json`, auto-provision Hybrid V4 keys, scripts, and `.gitignore` |
| `tci dev [--tauri]` | — | Launch browser HMR simulator or native sandboxed Tauri window (`--tauri`, `TCI_DRY_RUN=1`) |
| `tci build [--release\|--debug] [--arch] [--skip-app-build] [--auto-keygen] [--no-hybrid] [--no-sign] [--dry-run]` | — | Package single-file SFX V3 (Ed25519) or V4 Hybrid (Ed25519 + ML-DSA-65) Windows `-Setup.exe` |
| `tci cert check [cert.cer]` | — | Locate Windows SDK `signtool.exe` and optionally inspect certificate thumbprint |
| `tci cert generate [--out-dir] [--subject] [--write-config]` | — | Create self-signed `.cer` + `.key.pem` dev cert (and optionally add pin to `tci.config.json`) |
| `tci cert keygen [--hybrid] [--no-write-config] [--force] [--out-dir]` | — | Generate Ed25519 / Hybrid ML-DSA-65 keys & auto-wire `tci.config.json` `sign` |
| `tci cert verify <setup.exe \| cert.cer>` | — | Inspect SFX V3/V4 footer, hybrid signatures & runtime pin, or verify X.509 thumbprint |
| `tci winget [-o ./winget] [--url <url>]` | — | Generate WinGet submission YAML manifest (`winget-pkgs`) |
| `tci upgrade [--reset-ui] [--dry-run]` | `update` | Synchronize client SDK, core crate, and installer metadata to latest version |
| `tci clean [--all] [--dry-run]` | — | Clean intermediate staging artifacts (`.tci/`, `.payload_staging/`, `dist/`) |
| `tci check` | `doctor` | Verify Node, Bun, Rust, Tauri CLI (local/global/cargo), `tci-runtime.exe`, and config sync |

---

## ⚙️ Full Configuration Schema (`tci.config.json`)

```jsonc
{
  "template": "svelte",
  "productName": "Acme Studio",
  "identifier": "com.acme.studio",
  "version": "1.0.0",
  "publisher": "Acme Software Inc.",
  "mainBinaryName": "acme-studio.exe",
  "obfuscate": true, // Strips sourcemaps, encodes JS strings, externalizes tci-guard.js, enables SFX CTR armor
  "ui": {
    "root": "./installer",
    "outDir": "./installer/dist",
    "window": {
      "frame": false // Clean borderless UI: disables native shadow, 1px DWM white top border, and Windows glass backdrop
    }
  },
  "install": {
    "mode": "perUser", // "perUser" | "perMachine" | "both"
    "defaultDir": null,
    "allowDowngrade": false,
    "shortcuts": {
      "desktop": true,
      "startMenu": true,
      "startMenuFolder": "Acme"
    },
    "autostart": "ask", // "ask" | "always" | "never"
    "runAfterInstall": true,
    "license": "./LICENSE",
    "addToPath": false
  },
  "compression": "zstd", // "zstd" | "zip"
  "certificates": [
    {
      "path": "./certs/root-ca.cer",
      "store": "TrustedPublisher",
      "scope": "currentUser",
      "sha256Thumbprint": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "removeOnUninstall": true,
      "allowRootCa": false
    }
  ],
  "sign": {
    // Authenticode PE code signing (signtool.exe — prefer certificateThumbprint or sign.command over PFX /p argv)
    "certificateThumbprint": "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    "timestampUrl": "http://timestamp.digicert.com",
    // Mandatory release SFX V3 Ed25519 manifest & runtime pinning
    "ed25519PrivateKeyPath": "./certs/tci-signing.key.pem",
    "ed25519PrivateKeyEnv": "TCI_SIGNING_PRIVATE_KEY",
    "ed25519PublicKeyHex": "64-hex-chars-from-tci-cert-keygen",
    // Optional Post-Quantum SFX V4 Hybrid (Ed25519 + FIPS 204 ML-DSA-65 via `tci cert keygen --hybrid`)
    "mlDsa65SeedPath": "./certs/tci-signing-mldsa65.seed.hex",
    "mlDsa65SeedEnv": "TCI_SIGNING_MLDSA65_SEED",
    "mlDsa65PublicKeySha256": "64-hex-chars-sha256-of-mldsa65-pubkey"
  },
  "output": "./dist"
}
```

---

## 📦 Monorepo Architecture

- [`packages/core`](./packages/core/README.md) (`tauri-custom-installer-core`): Rust SFX V3/V4 Hybrid (Ed25519 + FIPS 204 ML-DSA-65) engine, `SectionReader`, `.tar.zst`/`.zip` handle-verified transactional extractor, Win32 COM/CryptoAPI/DWM OS integration, Registry sandbox, `tci://` protocol handler, and `packages/core/fuzz/` `cargo-fuzz` targets.
- [`packages/client`](./packages/client/README.md) (`@tauri-custom-installer/client`): Framework-agnostic SDK (`InstallerApi`, `createInstallerStore`, simulator driver, RTL/i18n) + React/Svelte/Vue/Solid bindings.
- [`packages/cli`](./packages/cli/README.md) (`@tauri-custom-installer/cli`): `tci` CLI for scaffolding, obfuscation, SFX V3/V4 Hybrid packaging, pure-Node streaming ZIP creation, certificates, signing, and WinGet generation.
- [`packages/runtime`](./packages/runtime/Cargo.toml) (`tci-runtime`): Minimal Tauri v2 runtime executable embedded at the head of Single-File SFX binaries.
- [Architecture Deep-Dive](./docs/ARCHITECTURE.md) | [Integration Guide](./docs/INTEGRATION_GUIDE.md) | [Security Policy](./SECURITY.md) | [CI/CD Guide](./docs/CI_CD.md) | [Windows Registry Spec](./docs/WINDOWS_REGISTRY.md) | [llms.txt](./llms.txt)

---

## 🧪 Repository Health & Orchestrator

Maintain repository hygiene, synchronize versions, and run audits across all packages:

```bash
# Run full clean, version sync, security/UI audits, and package test suites:
npm run orchestrate

# Individual orchestrator stages:
npm run orchestrate:clean
npm run orchestrate:sync
npm run orchestrate:audit
npm run orchestrate:audit:ui
npm run orchestrate:audit:diff
npm run orchestrate:verify
```

---

## 🔒 Security & Supply-Chain Transparency

- **Supported Releases**: Always use the latest release (`>= 0.4.0`). Versions `<= 0.3.0` have known security advisories (`TCI-01`–`TCI-07`) and `0.3.1`–`0.3.4` lack SFX V4 Hybrid PQ signing and `0.4.0` release fail-closed pinning — see [`SECURITY.md`](./SECURITY.md) for the full advisory table, architectural defenses, and private vulnerability reporting instructions.
- **Provenance**: Published npm packages (`@tauri-custom-installer/cli` and `@tauri-custom-installer/client`) and GitHub Release artifacts are released via SHA-pinned GitHub Actions using **npm Trusted Publishing (OIDC)** and **`actions/attest-build-provenance` (SLSA)** — no long-lived `NPM_TOKEN` secret.

---

## 📄 License

[MIT](./LICENSE) © [kmaksuut](https://github.com/kmaksuut) & Tauri Custom Installer Contributors
