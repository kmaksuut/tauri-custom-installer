# Continuous Integration & Delivery (CI/CD)

Automate building, SFX V3 Ed25519 signing, Authenticode signing, and releasing your custom Tauri v2 installer executables on GitHub Actions.

---

## GitHub Actions Release Workflow (For Your Tauri App)

Create `.github/workflows/release-installer.yml` in your repository:

```yaml
name: Release Custom Installer

on:
  push:
    tags:
      - 'v*'

permissions:
  contents: write

jobs:
  build-installer:
    runs-on: windows-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v7

      - name: Install Bun
        uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest

      - name: Install Rust Toolchain
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: x86_64-pc-windows-msvc

      - name: Cache Cargo Dependencies
        uses: Swatinem/rust-cache@v2

      - name: Install Root & Installer Dependencies
        shell: pwsh
        run: |
          bun install
          Push-Location installer
          bun install
          Pop-Location

      - name: Decode Authenticode PFX (Optional)
        if: ${{ secrets.CERT_PFX_BASE64 != '' }}
        shell: pwsh
        run: |
          New-Item -ItemType Directory -Force -Path ./certs | Out-Null
          [System.IO.File]::WriteAllBytes("./certs/codesign.pfx", [System.Convert]::FromBase64String("${{ secrets.CERT_PFX_BASE64 }}"))

      - name: Build & Sign Custom Installer (SFX V3)
        shell: pwsh
        env:
          TCI_SIGNING_PRIVATE_KEY: ${{ secrets.TCI_SIGNING_PRIVATE_KEY }}
          TCI_PFX_PASSWORD: ${{ secrets.CERT_PASSWORD }}
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
        run: bun run installer:build

      - name: Verify SFX V3 Signature & Trailer
        shell: pwsh
        run: |
          $exe = Get-ChildItem dist/*-Setup-*-x64.exe | Select-Object -First 1
          bunx tci cert verify $exe.FullName

      - name: Publish GitHub Release
        uses: softprops/action-gh-release@v3
        with:
          files: |
            dist/*-Setup-*.exe
            dist/latest.json
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

> [!TIP]
> Setting `TCI_SIGNING_PRIVATE_KEY` (generated via `bunx tci cert keygen`) causes `tci build` to automatically derive the public key and compile `installer/src-tauri` with `TCI_TRUSTED_PUBKEY_HEX` and `TCI_REQUIRE_PINNED_V3=1`, pinning your publisher identity into the SFX runtime executable.

---

## Publishing `tauri-custom-installer` Releases to GitHub & npmjs.com

This monorepo ships two hardened workflows:

- **`.github/workflows/ci.yml`**: Runs `cargo test --package tauri-custom-installer-core`, `cargo check --package tci-runtime`, `cargo clippy --all-targets -- -D warnings`, `cargo audit` (via `taiki-e/install-action@v2` + `.cargo/audit.toml`), `bun audit --audit-level=high`, Client SDK & CLI unit/E2E tests, `npm run orchestrate:audit`, subpackage `npm pack --dry-run` cleanliness checks, and production builds of all 5 templates.
- **`.github/workflows/release.yml`**: Triggered on `v*` tag pushes or manual `workflow_dispatch`, automating:
  1. Strict `vX.Y.Z` tag vs `package.json` / `Cargo.toml` / `packages/runtime/tauri.conf.json` version parity checks.
  2. Full Rust, Client SDK, CLI, and Orchestrator security verification.
  3. Building `tci-runtime-x64.exe`, `.tgz` tarballs, `SHA256SUMS.txt`, and publishing the GitHub Release.
  4. Publishing **`@tauri-custom-installer/client`** and **`@tauri-custom-installer/cli`** to `npmjs.com` using **npm Trusted Publishing (GitHub Actions OIDC, `id-token: write`, `--provenance`)** — no long-lived `NPM_TOKEN` secret required.

### Dry-Run Before Tagging

Run the `Release` workflow manually via **Actions → Release → Run workflow** with `dry_run: true` to validate `npm publish --dry-run --access public` and preview release assets before pushing a `v*` tag.
