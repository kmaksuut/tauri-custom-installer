#!/usr/bin/env node

import { Command } from 'commander';
import { runBuild } from './commands/build';
import { runCert } from './commands/cert';
import { runCheck } from './commands/check';
import { runClean } from './commands/clean';
import { runDev } from './commands/dev';
import { getCliPackageVersion, runInit } from './commands/init';
import { runUpgrade } from './commands/upgrade';
import { runWinget } from './commands/winget';

export function createProgram(): Command {
  const program = new Command();

  program
    .name('tauri-custom-installer')
    .alias('tci')
    .description(
      'Build modern, web-based (React, Three.js 3D, Svelte, Vue, Solid, Vanilla) custom installers for Tauri v2'
    )
    .version(getCliPackageVersion());

  program
    .command('init')
    .description('Scaffold a custom installer UI workspace into ./installer')
    .option('-t, --template <type>', 'UI template: react, nebula-3d, svelte, vue, vanilla')
    .option('-n, --name <appName>', 'Override application name')
    .option('-m, --mode <scope>', 'Default install scope: perUser, perMachine, both')
    .option('-y, --yes', 'Skip interactive prompts and use recommended defaults')
    .option('-f, --force', 'Overwrite existing installer directory')
    .option('--no-keygen', 'Skip automatic SFX signing keypair generation during init')
    .option('--hybrid', 'Generate Hybrid SFX V4 (Ed25519 + ML-DSA-65) signing keys (default)')
    .option('--no-hybrid', 'Generate Ed25519-only SFX V3 signing keys instead of Hybrid V4')
    .action(runInit);

  program
    .command('dev')
    .description('Start installer UI dev server with safe mock API or TCI_DRY_RUN=1')
    .option('--tauri', 'Launch full Tauri native window with TCI_DRY_RUN=1 sandboxed registry')
    .action(runDev);

  program
    .command('build')
    .description('Build the standalone single-file SFX setup executable')
    .option('-r, --release', 'Build release artifacts (default)', true)
    .option('-d, --debug', 'Include debug symbols')
    .option('--skip-app-build', 'Skip building the main Tauri app before bundling')
    .option('--arch <architecture>', 'Target architecture: x64, arm64, x86', 'x64')
    .option('--sign', 'Sign generated installer using config certificate/command')
    .option('--require-authenticode', 'Fail release build unless Authenticode signing is configured and succeeds')
    .option('--auto-keygen', 'Automatically generate and configure SFX signing keys if missing (including in CI)')
    .option('--hybrid', 'Use Hybrid V4 (Ed25519 + ML-DSA-65) when auto-generating signing keys (default)')
    .option('--no-hybrid', 'Use Ed25519-only SFX V3 when auto-generating signing keys')
    .option('--dry-run', 'Show build steps without creating output artifacts')
    .action(runBuild);

  program
    .command('upgrade')
    .alias('update')
    .description('Upgrade an existing ./installer workspace to the latest CLI, SDK, and metadata')
    .option('-t, --template <type>', 'Override detected template name')
    .option('--reset-ui', 'Re-copy template frontend files under ./installer/src')
    .option('--dry-run', 'Preview upgrade changes without modifying files')
    .option('-y, --yes', 'Skip interactive confirmations')
    .action(runUpgrade);

  program
    .command('clean')
    .description('Remove temporary staging, payload, and build artifacts in the workspace')
    .option('-a, --all', 'Also remove installer/src-tauri/target and installer/node_modules')
    .option('--dry-run', 'Show files that would be cleaned without deleting them')
    .action(runClean);

  program
    .command('winget')
    .description('Generate WinGet package manifests for your built installer')
    .option('-o, --out-dir <path>', 'Output directory for WinGet YAML manifests', './winget')
    .option('--out <file>', 'Explicit output file path for the generated WinGet YAML manifest')
    .option('--url <url>', 'Download URL of the installer executable for WinGet submission')
    .action(runWinget);

  program
    .command('check')
    .alias('doctor')
    .description('Verify local development prerequisites, tools, and project config sync')
    .action(runCheck);

  program
    .command('cert [action] [target]')
    .description('Inspect, generate, or verify Windows certificates and SFX V3/V4 hybrid Ed25519 + ML-DSA-65 layouts (check | generate | keygen | verify)')
    .option('--out-dir <dir>', 'Output directory for generated dev certificate or signing keys', './certs')
    .option('--subject <cn>', 'Subject Common Name for generated dev certificate', 'Tauri Custom Installer Dev')
    .option('--store <store>', 'Target Windows certificate store snippet (Root | TrustedPublisher | CA | My)', 'TrustedPublisher')
    .option('--scope <scope>', 'Certificate store scope snippet (currentUser | localMachine)', 'currentUser')
    .option('--hybrid', 'Generate post-quantum hybrid Ed25519 + FIPS 204 ML-DSA-65 (32-byte seed) SFX V4 keypair')
    .option('--write-config', 'Write generated signing keys or certificates into tci.config.json (default on for keygen)')
    .option('--no-write-config', 'Skip updating tci.config.json during keygen')
    .option('-f, --force', 'Overwrite existing signing keys on disk')
    .action(runCert);

  return program;
}

if (require.main === module) {
  createProgram().parse(process.argv);
}
