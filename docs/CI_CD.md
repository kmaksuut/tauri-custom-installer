# Continuous Integration & Delivery (CI/CD)

Automate building and releasing your custom Tauri v2 installer executables on GitHub Actions.

---

## GitHub Actions Release Workflow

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
        uses: actions/checkout@v4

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

      - name: Install Node & Bun Dependencies
        run: |
          bun install
          cd installer && bun install

      - name: Build Custom Installer
        run: bun run installer:build

      - name: Publish GitHub Release
        uses: softprops/action-gh-release@v2
        with:
          files: dist/*-Setup-*.exe
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

---

## Publishing `tauri-custom-installer` Releases to GitHub & npmjs.com

This repository ships `.github/workflows/release.yml` which automates:
1. Tag (`vX.Y.Z`) vs `package.json` / `Cargo.toml` / `packages/runtime/tauri.conf.json` version parity checks
2. Rust (`cargo test`), Client SDK, CLI, and Orchestrator security audits
3. Building `tci-runtime-x64.exe`, `.tgz` tarballs, `SHA256SUMS.txt`, and creating the GitHub Release
4. Publishing `@tauri-custom-installer/client`, `@tauri-custom-installer/cli`, and `tauri-custom-installer` to `npmjs.com` (via `NPM_TOKEN` secret or npm Trusted Publishing OIDC with `id-token: write`)

### Dry-Run Before Tagging

Run the `Release` workflow manually via **Actions → Release → Run workflow** with `dry_run: true` to validate `npm publish --dry-run --access public` and preview release assets before pushing a `v*` tag.

---

## Cross-Compilation & Signing

### Code Signing on Windows
To sign the resulting `<AppName>-Setup.exe` with your Authenticode Certificate, add a step before publishing:

```yaml
      - name: Sign Setup Executable
        run: |
          & "C:\Program Files (x86)\Windows Kits\10\bin\10.0.22621.0\x64\signtool.exe" sign `
            /f "${{ secrets.CERT_PATH }}" `
            /p "${{ secrets.CERT_PASSWORD }}" `
            /tr "http://timestamp.digicert.com" `
            /td sha256 `
            /fd sha256 `
            dist/*-Setup-*.exe
```
