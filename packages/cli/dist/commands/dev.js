"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runDev = runDev;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const picocolors_1 = __importDefault(require("picocolors"));
const config_1 = require("../utils/config");
const exec_1 = require("../utils/exec");
async function runDev(options = {}) {
    const { projectRoot: cwd, resolvedFromParent } = (0, config_1.resolveProjectRoot)(process.cwd());
    if (resolvedFromParent) {
        console.log(picocolors_1.default.gray(`  ℹ Detected project root at parent directory: ${cwd}`));
    }
    const appConfig = (0, config_1.detectAppConfig)(cwd);
    const installerDir = node_path_1.default.resolve(cwd, appConfig.uiRoot || './installer');
    if (!node_fs_1.default.existsSync(installerDir)) {
        console.error(picocolors_1.default.red(`❌ No '${appConfig.uiRoot}' directory found in ${cwd}`));
        console.error(picocolors_1.default.yellow(`Run '${picocolors_1.default.bold('tauri-custom-installer init')}' first.`));
        process.exit(1);
    }
    const pm = (0, config_1.detectPackageManager)(installerDir);
    const installHint = pm === 'bun' ? 'bun install' : `${pm} install`;
    if (!node_fs_1.default.existsSync(node_path_1.default.join(installerDir, 'node_modules'))) {
        console.error(picocolors_1.default.red(`❌ Missing dependencies in '${node_path_1.default.relative(cwd, installerDir) || 'installer'}/node_modules'.`));
        console.error(picocolors_1.default.yellow(`Run '${picocolors_1.default.bold(`cd ${appConfig.uiRoot || './installer'} && ${installHint}`)}' first, then re-run this command.`));
        process.exit(1);
    }
    if (options.native || options.tauri) {
        if ((0, config_1.ensureViteDevWatchIgnored)(installerDir)) {
            console.log(picocolors_1.default.gray(`  ℹ Added src-tauri watcher exclusions to vite.config to prevent Windows EBUSY locks.`));
        }
        if ((0, config_1.ensureCargoCustomProtocolFeature)(installerDir)) {
            console.log(picocolors_1.default.gray(`  ℹ Updated Cargo.toml [features] so 'tauri dev' loads live HMR URL.`));
        }
        const tauriCli = (0, exec_1.resolveTauriCliCommand)([installerDir, cwd]);
        if (!tauriCli) {
            console.error(picocolors_1.default.red('❌ Tauri CLI not found (checked local node_modules/.bin/tauri, PATH, and cargo tauri).'));
            console.error(picocolors_1.default.yellow(`Install it with '${picocolors_1.default.bold(pm === 'bun' ? 'bun add -d @tauri-apps/cli' : `${pm} install -D @tauri-apps/cli`)}' or '${picocolors_1.default.bold('cargo install tauri-cli')}'.`));
            process.exit(1);
        }
        console.log(picocolors_1.default.cyan(`\n🚀 Starting native installer window in ${picocolors_1.default.bold('DRY-RUN SANDBOX')} mode...`));
        console.log(picocolors_1.default.gray(`Using Tauri CLI (${tauriCli.source}${tauriCli.version ? `: ${tauriCli.version}` : ''}). Registry writes are isolated under HKCU\\Software\\tci-sandbox.\n`));
        await (0, exec_1.runProcess)(tauriCli.command, [...tauriCli.prefixArgs, 'dev'], {
            cwd: installerDir,
            env: {
                TCI_DRY_RUN: '1',
            },
        });
        return;
    }
    console.log(picocolors_1.default.cyan(`\n🚀 Starting installer UI development server with Hot Module Replacement...`));
    console.log(picocolors_1.default.gray(`Mock simulation engine is active (?scenario=success|app_running|already_installed_upgrade|insufficient_space|uninstall).\n`));
    await (0, exec_1.runProcess)(pm, ['run', 'dev'], { cwd: installerDir });
}
