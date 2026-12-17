import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import {
  detectAppConfig,
  detectPackageManager,
  ensureCargoCustomProtocolFeature,
  ensureViteDevWatchIgnored,
  resolveProjectRoot,
} from '../utils/config';
import { resolveTauriCliCommand, runProcess } from '../utils/exec';

export interface DevOptions {
  native?: boolean;
  tauri?: boolean;
}

export async function runDev(options: DevOptions = {}): Promise<void> {
  const { projectRoot: cwd, resolvedFromParent } = resolveProjectRoot(process.cwd());
  if (resolvedFromParent) {
    console.log(pc.gray(`  ℹ Detected project root at parent directory: ${cwd}`));
  }
  const appConfig = detectAppConfig(cwd);
  const installerDir = path.resolve(cwd, appConfig.uiRoot || './installer');

  if (!fs.existsSync(installerDir)) {
    console.error(pc.red(`❌ No '${appConfig.uiRoot}' directory found in ${cwd}`));
    console.error(pc.yellow(`Run '${pc.bold('tauri-custom-installer init')}' first.`));
    process.exit(1);
  }

  const pm = detectPackageManager(installerDir);
  const installHint = pm === 'bun' ? 'bun install' : `${pm} install`;

  if (!fs.existsSync(path.join(installerDir, 'node_modules'))) {
    console.error(pc.red(`❌ Missing dependencies in '${path.relative(cwd, installerDir) || 'installer'}/node_modules'.`));
    console.error(
      pc.yellow(
        `Run '${pc.bold(`cd ${appConfig.uiRoot || './installer'} && ${installHint}`)}' first, then re-run this command.`
      )
    );
    process.exit(1);
  }

  if (options.native || options.tauri) {
    if (ensureViteDevWatchIgnored(installerDir)) {
      console.log(
        pc.gray(`  ℹ Added src-tauri watcher exclusions to vite.config to prevent Windows EBUSY locks.`)
      );
    }
    if (ensureCargoCustomProtocolFeature(installerDir)) {
      console.log(
        pc.gray(`  ℹ Updated Cargo.toml [features] so 'tauri dev' loads live HMR URL.`)
      );
    }
    const tauriCli = resolveTauriCliCommand([installerDir, cwd]);
    if (!tauriCli) {
      console.error(pc.red('❌ Tauri CLI not found (checked local node_modules/.bin/tauri, PATH, and cargo tauri).'));
      console.error(
        pc.yellow(
          `Install it with '${pc.bold(pm === 'bun' ? 'bun add -d @tauri-apps/cli' : `${pm} install -D @tauri-apps/cli`)}' or '${pc.bold('cargo install tauri-cli')}'.`
        )
      );
      process.exit(1);
    }

    console.log(
      pc.cyan(`\n🚀 Starting native installer window in ${pc.bold('DRY-RUN SANDBOX')} mode...`)
    );
    console.log(
      pc.gray(
        `Using Tauri CLI (${tauriCli.source}${tauriCli.version ? `: ${tauriCli.version}` : ''}). Registry writes are isolated under HKCU\\Software\\tci-sandbox.\n`
      )
    );
    await runProcess(tauriCli.command, [...tauriCli.prefixArgs, 'dev'], {
      cwd: installerDir,
      env: {
        TCI_DRY_RUN: '1',
      },
    });
    return;
  }

  console.log(
    pc.cyan(`\n🚀 Starting installer UI development server with Hot Module Replacement...`)
  );
  console.log(
    pc.gray(
      `Mock simulation engine is active (?scenario=success|app_running|already_installed_upgrade|insufficient_space|uninstall).\n`
    )
  );

  await runProcess(pm, ['run', 'dev'], { cwd: installerDir });
}
