# @tauri-custom-installer/cli

Command-line toolkit (`tci` / `tauri-custom-installer`) for scaffolding, developing, signing, hardening, and packaging Single-File Windows SFX V3/V4 (Ed25519 & Hybrid Post-Quantum FIPS 204 ML-DSA-65) installers for **Tauri v2** applications—without NSIS or WiX.

## Installation

Install in your Tauri v2 workspace (recommended so `bunx tci ...` / `npx tci ...` works reliably) or run directly:

```bash
# Using Bun (recommended):
bun add -d @tauri-custom-installer/cli@latest
# Or run without local install:
bunx @tauri-custom-installer/cli@latest init --template svelte

# Using npm:
npm install -D @tauri-custom-installer/cli@latest
# Or run without local install:
npx @tauri-custom-installer/cli@latest init --template svelte
```

Both `tci` and `tauri-custom-installer` bin aliases are exposed (`bin/tci.js`).

## CLI Commands

### `tci init`

Scaffolds an installer UI directory (`./installer` by default), writes `tci.config.json`, adapts `installer/src-tauri/tauri.conf.json` commands (`beforeDevCommand` / `beforeBuildCommand`) to your package manager (`bun`, `npm`, `pnpm`, or `yarn`), generates Hybrid V4 signing keys into `./certs/` (wired into `tci.config.json`), adds helper scripts to `package.json`, and updates `.gitignore`.

```bash
bunx tci init --template react
bunx tci init --template 3d
bunx tci init --template svelte
bunx tci init --template vue
bunx tci init --template vanilla
```

| Template | Stack & Experience |
| --- | --- |
| `react` *(default)* | React 19 + Tailwind CSS — Classic **Next → Next → Next → Install** wizard with `ElectricBorder` & `SpotlightCard` |
| `3d` | Three.js GLSL Shaders + WebGL + React — Spatial 3D console UI with Web Audio SFX and fallback guard |
| `svelte` | Svelte 5 Runes (`$state`) — Ultra-light reactive installer |
| `vue` | Vue 3 Composition API — `<script setup lang="ts">` wizard |
| `vanilla` | Zero-framework TypeScript/HTML/CSS — Minimal binary footprint |

- **Flags**:
  - `-t, --template <type>` — UI starter template
  - `-n, --name <appName>` — Override application display name
  - `-m, --mode <scope>` — Default install scope: `perUser` (default), `perMachine`, or `both`
  - `-y, --yes` — Skip interactive prompts
  - `-f, --force` — Overwrite existing `./installer` directory
  - `--no-keygen` — Skip automatic SFX signing key generation
  - `--no-hybrid` — Generate Ed25519-only SFX V3 keys instead of Hybrid V4 (`--hybrid` default)

After `init`, install the installer UI dependencies:

```bash
cd installer && bun install   # or: npm install
```

### `tci dev [--tauri]`

- **Browser HMR simulator (`bunx tci dev`)**: Starts Vite in `./installer` (`react` / `3d`: `:1421`, `vanilla`: `:1422`, `svelte`: `:1423`, `vue`: `:1424`) with `@tauri-custom-installer/client` mock scenarios (`?scenario=success|app_running|already_installed_upgrade|insufficient_space|uninstall`).
- **Native Windows sandbox (`bunx tci dev --tauri`)**: Automatically locates your local `@tauri-apps/cli` (`node_modules/.bin/tauri.exe` on Bun, `tauri.cmd` on npm/pnpm/yarn), global `tauri`, or `cargo tauri`, and launches the real frameless Tauri v2 window with **`TCI_DRY_RUN=1`** (registry writes isolated under `HKCU\Software\tci-sandbox\...` and CryptoAPI cert enrollment in validated no-op mode).

### `tci build`

Compiles your Tauri application and installer frontend, stages certificates & payload archives, and produces a standalone Windows `dist/<AppName>-Setup-<version>-<arch>.exe` SFX executable:

1. **Tauri & UI Build**: Compiles your main Tauri binary (`--skip-app-build` skips this step), streams payload files into `.tar.zst` or `.zip` in O(1) memory (`utils/archiver.ts`), and builds `./installer/dist`.
2. **Release UI Obfuscation**: When `obfuscate !== false` on release builds, removes `.map` sourcemaps, strips comments, externalizes the strict-CSP runtime guard (`tci-guard.js`), and encodes JS string literals (`utils/obfuscator.ts`).
3. **Certificate Staging & Mandatory Pinning**: Validates configured `.cer`/`.crt` certificates (`certificates[]` in `tci.config.json`), requires a matching 64-character `sha256Thumbprint` pin on release builds, and stages them under `.tci/certs/`.
4. **SFX V3 Ed25519 & V4 Hybrid (Ed25519 + FIPS 204 ML-DSA-65) Signing**: `tci init` auto-generates Hybrid V4 keys into `./certs/` and wires `tci.config.json` `sign`; local `tci build` also auto-provisions missing keys (while CI stays fail-closed unless `--auto-keygen` is passed). When an optional 32-byte ML-DSA-65 private seed (`sign.mlDsa65SeedPath` or `TCI_SIGNING_MLDSA65_SEED`; run `tci cert keygen --hybrid`) is configured, `tci build` uses **SFX V4 Hybrid** (`TCI_SFX_V4` + bounded `TCI_SIG4` TLV signature block), compiles or verifies the runtime with `TCI_TRUSTED_PUBKEY_HEX` + `TCI_TRUSTED_PQ_PUBKEY_SHA256` + `TCI_REQUIRE_HYBRID=1` (rejecting V1/V2/V3 downgrades and requiring **both** Ed25519 and ML-DSA-65 signatures to verify), signs both `*_SETUP` and `*_UNINST` transcripts, and applies SHA-256 CTR armoring (obfuscation, not confidentiality encryption). All workspace commands also auto-detect the parent project root if invoked from inside `./installer/`.
5. **Authenticode Code Signing & Updater `.sig`**: Signs the executable via `sign.command`, store thumbprint (`sign.certificateThumbprint`, recommended so no password traverses process `argv`), or PFX (`sign.pfxPath` + `sign.passwordEnv`) + RFC 3161 timestamping (`timestampUrl`) while redacting `/p <secret>` on error. When `createUpdaterArtifacts` is enabled, resolves real Tauri minisign `.sig` signatures (`TAURI_SIGNING_PRIVATE_KEY`) for `dist/latest.json`.

Flags: `-r, --release` (default), `-d, --debug`, `--skip-app-build`, `--arch <x64|arm64|x86>`, `--require-authenticode`, `--auto-keygen`, `--hybrid` / `--no-hybrid`, `--sign` / `--no-sign`, `--dry-run`.

### `tci cert [action] [target]`

- `tci cert check [cert.cer]` — Locates `signtool.exe` in PATH or Windows Kits 10/11 and optionally inspects an X.509 `.cer`/`.crt`/`.pem` file.
- `tci cert generate [--out-dir ./certs] [--subject "..."] [--write-config]` — Generates a pure-Node self-signed DER `.cer` + PKCS#8 `.key.pem` test certificate and (with `--write-config`) appends the SHA-256 thumbprint entry straight into `tci.config.json` `certificates[]`.
- `tci cert keygen [--hybrid] [--no-write-config] [--force] [--out-dir ./certs]` — Generates an Ed25519 SFX V3 publisher signing keypair (or with `--hybrid`, Hybrid V4 Ed25519 + 32-byte ML-DSA-65 seed) and automatically updates `tci.config.json` `sign` + `.gitignore` (unless `--no-write-config`; pass `--force` to overwrite existing keys).
- `tci cert verify <setup.exe | cert.cer>` — Inspects SFX V1/V2/V3/V4 footers, Ed25519 + ML-DSA-65 hybrid signatures, runtime pin records, runtime SHA-256, and Authenticode trailers on `.exe` files, **or** parses and prints SHA-256 thumbprints for `.cer`/`.crt`/`.pem` certificates.

### `tci upgrade` (alias: `update`)

Synchronizes `@tauri-custom-installer/client`, `tauri-custom-installer-core`, `installer.config.json`, `Cargo.toml`, `tauri.conf.json`, `capabilities/`, `installer/AGENTS.md`, `.gitignore`, and root `package.json` scripts cleanly (`--reset-ui`, `--dry-run`, `-t <template>`).

### `tci clean`

Removes temporary `.tci/`, `installer/.payload_staging/`, `installer/src-tauri/payload/`, `installer/src-tauri/gen/`, and `installer/dist/` (`--all` also removes `installer/src-tauri/target` and `installer/node_modules`; supports `--dry-run`).

### `tci check` (alias: `doctor`)

Verifies Node.js, Bun, Rust/Cargo, Tauri CLI (local `node_modules/.bin`, PATH, or `cargo tauri`), prebuilt `tci-runtime.exe`, `installer/node_modules`, and `tci.config.json` sync.

### `tci winget`

Generates a **WinGet** (`winget-pkgs`) singleton manifest YAML from `tci.config.json` and the built `-Setup.exe` SHA-256 hash:

```bash
bunx tci winget -o ./winget --url https://github.com/org/repo/releases/download/v1.0.0/My-App-Setup-1.0.0-x64.exe
```

## Configuration (`tci.config.json`)

```jsonc
{
  "template": "svelte",
  "productName": "My App",
  "identifier": "com.example.myapp",
  "version": "1.0.0",
  "publisher": "Example Corp",
  "mainBinaryName": "my-app.exe",
  "obfuscate": true,
  "ui": {
    "root": "./installer",
    "outDir": "./installer/dist"
  },
  "install": {
    "mode": "perUser",
    "shortcuts": { "desktop": true, "startMenu": true },
    "autostart": "ask",
    "runAfterInstall": true
  },
  "compression": "zstd",
  "certificates": [
    {
      "path": "./certs/company-root.cer",
      "store": "TrustedPublisher",
      "scope": "currentUser",
      "sha256Thumbprint": "64-char-sha256-hex-required-in-release",
      "removeOnUninstall": true,
      "allowRootCa": false
    }
  ],
  "sign": {
    "certificateThumbprint": "40-char-cert-store-sha1-thumbprint",
    "timestampUrl": "http://timestamp.digicert.com",
    "ed25519PrivateKeyPath": "./certs/tci-signing.key.pem",
    "ed25519PrivateKeyEnv": "TCI_SIGNING_PRIVATE_KEY",
    "ed25519PublicKeyHex": "64-char-ed25519-pubkey-hex",
    "mlDsa65SeedPath": "./certs/tci-signing-mldsa65.seed.hex",
    "mlDsa65SeedEnv": "TCI_SIGNING_MLDSA65_SEED",
    "mlDsa65PublicKeySha256": "64-char-mldsa65-pubkey-sha256-hex"
  },
  "output": "./dist"
}
```

## Security & Operational Guarantees

- **Zero Credential Leaks**: Command execution spawns native Windows `.exe` binaries with `shell: false`, escapes `.cmd`/`.bat` shims safely, and redacts `/p <secret>` arguments automatically on error (`utils/exec.ts`).
- **Ignore Hygiene**: `tci init` updates `.gitignore` to exclude `certs/`, `*.pfx`, `*.p12`, `*.key`, `*.key.pem`, `.tci/`, `installer/.payload_staging/`, and `installer/src-tauri/payload/`.
- **Provenance**: Published to npmjs.com via GitHub Actions OIDC Trusted Publishing with SLSA provenance.

## License

[MIT](https://github.com/kmaksuut/tauri-custom-installer/blob/master/LICENSE) © kmaksuut & Tauri Custom Installer Contributors
