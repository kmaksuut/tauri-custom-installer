# Continuous Integration & Delivery (CI/CD)

Automate building, SFX V3 (Ed25519) or V4 Hybrid (Ed25519 + FIPS 204 ML-DSA-65) signing, Authenticode signing, and releasing your custom Tauri v2 installer executables on GitHub Actions.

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

      - name: Build & Sign Custom Installer (SFX V3 or V4 Hybrid)
        shell: pwsh
        env:
          TCI_SIGNING_PRIVATE_KEY: ${{ secrets.TCI_SIGNING_PRIVATE_KEY }}
          # Optional: set TCI_SIGNING_MLDSA65_SEED (from `tci cert keygen --hybrid`) to upgrade output to SFX V4 Hybrid
          TCI_SIGNING_MLDSA65_SEED: ${{ secrets.TCI_SIGNING_MLDSA65_SEED }}
          TCI_PFX_PASSWORD: ${{ secrets.CERT_PASSWORD }}
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
        run: bun run installer:build

      - name: Verify SFX V3/V4 Signature, Runtime Pin & Trailer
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
> Setting `TCI_SIGNING_PRIVATE_KEY` (from `bunx tci cert keygen`) causes `tci build` to derive the public key and compile `installer/src-tauri` with `TCI_TRUSTED_PUBKEY_HEX` and `TCI_REQUIRE_PINNED_V3=1`. Adding `TCI_SIGNING_MLDSA65_SEED` (from `bunx tci cert keygen --hybrid`) automatically upgrades the build to SFX V4 Hybrid with `TCI_TRUSTED_PQ_PUBKEY_SHA256` and `TCI_REQUIRE_HYBRID=1`.

---

## Publishing `tauri-custom-installer` Releases to GitHub & npmjs.com

This monorepo ships SHA-pinned, job-scoped workflows:

- **`.github/workflows/ci.yml`**: Runs `cargo test --package tauri-custom-installer-core` (including `security_audit_tests.rs`), `cargo check --package tci-runtime`, `cargo clippy --all-targets -- -D warnings`, `cargo audit` (via `taiki-e/install-action` + `.cargo/audit.toml`), `cargo deny check advisories sources` (`deny.toml`), `bun audit --audit-level=moderate`, Client SDK & CLI unit/E2E tests, `npm run orchestrate:audit`, subpackage `npm pack --dry-run` cleanliness checks, and production builds of all 5 templates.
- **`.github/workflows/release.yml`**: Triggered on `v*` tag pushes or manual `workflow_dispatch`, automating:
  1. Strict `vX.Y.Z` tag vs `package.json` / `Cargo.toml` / `packages/runtime/tauri.conf.json` version parity checks.
  2. Full Rust, `cargo clippy`, `cargo audit`, Client SDK (`--frozen-lockfile`), CLI, and Orchestrator security verification.
  3. Building (and optionally Authenticode-signing + `signtool verify /pa` verifying via `secrets.AUTHENTICODE_PFX_BASE64`) `tci-runtime-x64.exe` when `vars.TCI_TRUSTED_PUBKEY_HEX` (and optional `TCI_TRUSTED_PQ_PUBKEY_SHA256` / `TCI_REQUIRE_HYBRID`) is set, `.tgz` tarballs, `SHA256SUMS.txt`, SLSA build provenance (`actions/attest-build-provenance`), and publishing the GitHub Release.
  4. Publishing **`@tauri-custom-installer/client`** and **`@tauri-custom-installer/cli`** to `npmjs.com` exclusively via **npm Trusted Publishing (GitHub Actions OIDC, `id-token: write`, `--provenance`)** — zero long-lived `NPM_TOKEN` secrets.

### Dry-Run Before Tagging

Run the `Release` workflow manually via **Actions → Release → Run workflow** with `dry_run: true` to validate `npm publish --dry-run --access public` and preview release assets before pushing a `v*` tag.
