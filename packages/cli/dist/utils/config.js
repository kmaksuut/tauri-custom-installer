"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.defineConfig = defineConfig;
exports.detectPackageManager = detectPackageManager;
exports.resolveProjectRoot = resolveProjectRoot;
exports.ensureProjectGitignore = ensureProjectGitignore;
exports.mergeTciConfigSign = mergeTciConfigSign;
exports.upsertTciConfigCertificate = upsertTciConfigCertificate;
exports.ensureViteDevWatchIgnored = ensureViteDevWatchIgnored;
exports.ensureCargoCustomProtocolFeature = ensureCargoCustomProtocolFeature;
exports.detectAppConfig = detectAppConfig;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
function defineConfig(config) {
    return config;
}
function detectPackageManager(cwd = process.cwd()) {
    const ua = process.env.npm_config_user_agent || '';
    if (ua.startsWith('bun/'))
        return 'bun';
    if (ua.startsWith('pnpm/'))
        return 'pnpm';
    if (ua.startsWith('yarn/'))
        return 'yarn';
    let curr = node_path_1.default.resolve(cwd);
    while (curr) {
        if (node_fs_1.default.existsSync(node_path_1.default.join(curr, 'bun.lock')) || node_fs_1.default.existsSync(node_path_1.default.join(curr, 'bun.lockb'))) {
            return 'bun';
        }
        if (node_fs_1.default.existsSync(node_path_1.default.join(curr, 'pnpm-lock.yaml'))) {
            return 'pnpm';
        }
        if (node_fs_1.default.existsSync(node_path_1.default.join(curr, 'yarn.lock'))) {
            return 'yarn';
        }
        if (node_fs_1.default.existsSync(node_path_1.default.join(curr, 'package-lock.json'))) {
            return 'npm';
        }
        const parent = node_path_1.default.dirname(curr);
        if (parent === curr)
            break;
        curr = parent;
    }
    return 'npm';
}
/**
 * Resolves the workspace root directory containing `tci.config.json` or `installer/`.
 * If invoked from inside `./installer`, automatically walks up to the parent directory.
 */
function resolveProjectRoot(cwd = process.cwd()) {
    const resolved = node_path_1.default.resolve(cwd);
    if (node_fs_1.default.existsSync(node_path_1.default.join(resolved, 'tci.config.json')) ||
        node_fs_1.default.existsSync(node_path_1.default.join(resolved, 'installer'))) {
        return { projectRoot: resolved, resolvedFromParent: false };
    }
    const parent = node_path_1.default.dirname(resolved);
    if (parent !== resolved &&
        (node_fs_1.default.existsSync(node_path_1.default.join(parent, 'tci.config.json')) ||
            (node_path_1.default.basename(resolved).toLowerCase() === 'installer' &&
                node_fs_1.default.existsSync(node_path_1.default.join(parent, 'installer'))))) {
        return { projectRoot: parent, resolvedFromParent: true };
    }
    return { projectRoot: resolved, resolvedFromParent: false };
}
/**
 * Ensures `.gitignore` in the project root excludes temporary installer staging files
 * and private signing secrets (`certs/`, `*.key.pem`, `*.seed.hex`, `*.pfx`).
 */
function ensureProjectGitignore(cwd) {
    const gitignorePath = node_path_1.default.join(cwd, '.gitignore');
    const existing = node_fs_1.default.existsSync(gitignorePath) ? node_fs_1.default.readFileSync(gitignorePath, 'utf8') : '';
    const additions = [];
    for (const entry of [
        '.tci/',
        'installer/.payload_staging/',
        'installer/src-tauri/payload/',
        'certs/',
        '*.pfx',
        '*.p12',
        '*.key',
        '*.key.pem',
        '*.seed.hex',
    ]) {
        if (!existing.includes(entry)) {
            additions.push(entry);
        }
    }
    if (additions.length > 0) {
        const prefix = existing.trimEnd();
        const content = prefix.length > 0 ? `${prefix}\n${additions.join('\n')}\n` : `${additions.join('\n')}\n`;
        node_fs_1.default.writeFileSync(gitignorePath, content, 'utf8');
    }
}
/**
 * Merges `sign` configuration fields into `<projectRoot>/tci.config.json` when present.
 * Returns true if `tci.config.json` existed and was updated.
 */
function mergeTciConfigSign(projectRoot, signPatch) {
    const tciConfigPath = node_path_1.default.join(projectRoot, 'tci.config.json');
    if (!node_fs_1.default.existsSync(tciConfigPath)) {
        return false;
    }
    const raw = JSON.parse(node_fs_1.default.readFileSync(tciConfigPath, 'utf8'));
    raw.sign = {
        ...(raw.sign || {}),
        ...signPatch,
    };
    node_fs_1.default.writeFileSync(tciConfigPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    return true;
}
/**
 * Appends or updates a pinned certificate entry in `<projectRoot>/tci.config.json` `certificates[]`.
 * Returns true if `tci.config.json` existed and was updated.
 */
function upsertTciConfigCertificate(projectRoot, certEntry) {
    const tciConfigPath = node_path_1.default.join(projectRoot, 'tci.config.json');
    if (!node_fs_1.default.existsSync(tciConfigPath)) {
        return false;
    }
    const raw = JSON.parse(node_fs_1.default.readFileSync(tciConfigPath, 'utf8'));
    const list = Array.isArray(raw.certificates) ? [...raw.certificates] : [];
    const normalizedPath = certEntry.path.replace(/\\/g, '/');
    const idx = list.findIndex((c) => c.path.replace(/\\/g, '/') === normalizedPath);
    const nextEntry = { ...certEntry, path: normalizedPath };
    if (idx >= 0) {
        list[idx] = nextEntry;
    }
    else {
        list.push(nextEntry);
    }
    raw.certificates = list;
    node_fs_1.default.writeFileSync(tciConfigPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    return true;
}
const VITE_WATCH_IGNORED_BLOCK = `    watch: {
      ignored: [
        '**/src-tauri/**',
        '**/.tci/**',
        '**/.payload_staging/**',
        /[\\\\/]src-tauri(?:[\\\\/]|$)/,
        /[\\\\/]\\.tci(?:[\\\\/]|$)/,
        /[\\\\/]\\.payload_staging(?:[\\\\/]|$)/,
      ],
    },`;
/**
 * Ensures `installer/vite.config.{ts,js,mts}` ignores `src-tauri/`, `.tci/`, and
 * `.payload_staging/` with both globs and Windows-safe RegExps so parallel Cargo
 * builds never trigger `EBUSY: resource busy or locked` crashes in Vite's watcher.
 */
function ensureViteDevWatchIgnored(installerDir) {
    for (const viteName of ['vite.config.ts', 'vite.config.js', 'vite.config.mts']) {
        const vitePath = node_path_1.default.join(installerDir, viteName);
        if (!node_fs_1.default.existsSync(vitePath))
            continue;
        const content = node_fs_1.default.readFileSync(vitePath, 'utf8');
        if (content.includes('src-tauri(?:')) {
            return false;
        }
        let updated = null;
        if (/watch\s*:\s*\{\s*ignored\s*:\s*\[[^\]]*src-tauri[^\]]*\]\s*,?\s*\}\s*,?/m.test(content)) {
            updated = content.replace(/[ \t]*watch\s*:\s*\{\s*ignored\s*:\s*\[[^\]]*src-tauri[^\]]*\]\s*,?\s*\}\s*,?/m, VITE_WATCH_IGNORED_BLOCK);
        }
        else if (/\bserver\s*:\s*\{/.test(content)) {
            updated = content.replace(/\bserver\s*:\s*\{/, `server: {\n${VITE_WATCH_IGNORED_BLOCK}`);
        }
        else if (/defineConfig\s*\(\s*\{/.test(content)) {
            updated = content.replace(/defineConfig\s*\(\s*\{/, `defineConfig({\n  server: {\n${VITE_WATCH_IGNORED_BLOCK}\n  },`);
        }
        if (updated && updated !== content) {
            node_fs_1.default.writeFileSync(vitePath, updated, 'utf8');
            return true;
        }
        return false;
    }
    return false;
}
/**
 * Ensures `installer/src-tauri/Cargo.toml` defines `custom-protocol` as a default Cargo
 * feature instead of hardcoding it on `tauri` dependencies, allowing `tauri dev`
 * (`--no-default-features`) to connect cleanly to Vite's live `devUrl`.
 */
function ensureCargoCustomProtocolFeature(installerDir) {
    const cargoPath = node_path_1.default.join(installerDir, 'src-tauri', 'Cargo.toml');
    if (!node_fs_1.default.existsSync(cargoPath))
        return false;
    let cargoStr = node_fs_1.default.readFileSync(cargoPath, 'utf8');
    const orig = cargoStr;
    cargoStr = cargoStr.replace(/features\s*=\s*\[\s*"wry"\s*,\s*"custom-protocol"\s*\]/g, 'features = ["wry"]');
    if (!/^\[features\]/m.test(cargoStr)) {
        const featureBlock = '\n[features]\ndefault = ["custom-protocol"]\ncustom-protocol = ["tauri/custom-protocol"]\n';
        if (/^\[workspace\]/m.test(cargoStr)) {
            cargoStr = cargoStr.replace(/\s*\[workspace\]/m, `${featureBlock}\n[workspace]`);
        }
        else {
            cargoStr = `${cargoStr.trimEnd()}\n${featureBlock}`;
        }
    }
    if (cargoStr !== orig) {
        node_fs_1.default.writeFileSync(cargoPath, cargoStr, 'utf8');
        return true;
    }
    return false;
}
function detectAppConfig(cwd = process.cwd()) {
    let appName = 'MyTauriApp';
    let version = '1.0.0';
    let identifier = 'com.tauri.custominstaller';
    let publisher = 'Tauri Developer';
    let cargoBinName = null;
    let resources = [];
    let externalBin = [];
    let fileAssociations = [];
    let urlSchemes = [];
    let signCommand;
    let certificateThumbprint;
    let timestampUrl;
    let signPfxPath;
    let signPasswordEnv;
    let requireAuthenticode = false;
    let ed25519PrivateKeyPath;
    let ed25519PrivateKeyEnv;
    let ed25519PublicKeyHex;
    let mlDsa65SeedPath;
    let mlDsa65SeedEnv;
    let mlDsa65PublicKeySha256;
    let certificates = [];
    let createUpdaterArtifacts = false;
    let installMode = 'perUser';
    let startMenuFolder;
    // 1. Check tauri.conf.json
    const tauriConfPaths = [
        node_path_1.default.join(cwd, 'src-tauri', 'tauri.conf.json'),
        node_path_1.default.join(cwd, 'tauri.conf.json'),
    ];
    for (const confPath of tauriConfPaths) {
        if (node_fs_1.default.existsSync(confPath)) {
            try {
                const content = JSON.parse(node_fs_1.default.readFileSync(confPath, 'utf8'));
                if (content.productName)
                    appName = content.productName;
                if (content.version)
                    version = content.version;
                if (content.identifier)
                    identifier = content.identifier;
                if (content.bundle?.publisher)
                    publisher = content.bundle.publisher;
                if (content.mainBinaryName)
                    cargoBinName = content.mainBinaryName;
                if (content.bundle?.resources)
                    resources = content.bundle.resources;
                if (Array.isArray(content.bundle?.externalBin))
                    externalBin = content.bundle.externalBin;
                if (Array.isArray(content.bundle?.fileAssociations)) {
                    fileAssociations = content.bundle.fileAssociations.map((a) => ({
                        ext: Array.isArray(a.ext) ? String(a.ext[0] || '') : String(a.ext || ''),
                        name: String(a.name || a.ext || 'Document'),
                        description: a.description ? String(a.description) : undefined,
                        mimeType: a.mimeType ? String(a.mimeType) : undefined,
                    }));
                }
                if (content.bundle?.windows?.nsis?.installMode) {
                    const mode = content.bundle.windows.nsis.installMode;
                    if (mode === 'perMachine' || mode === 'both')
                        installMode = mode;
                }
                if (content.bundle?.windows?.nsis?.startMenuFolder) {
                    startMenuFolder = String(content.bundle.windows.nsis.startMenuFolder);
                }
                if (content.bundle?.windows?.signCommand) {
                    signCommand =
                        typeof content.bundle.windows.signCommand === 'string'
                            ? content.bundle.windows.signCommand
                            : content.bundle.windows.signCommand.cmd;
                }
                if (content.bundle?.windows?.certificateThumbprint) {
                    certificateThumbprint = String(content.bundle.windows.certificateThumbprint);
                }
                if (content.bundle?.windows?.timestampUrl) {
                    timestampUrl = String(content.bundle.windows.timestampUrl);
                }
                if (content.bundle?.createUpdaterArtifacts) {
                    createUpdaterArtifacts = Boolean(content.bundle.createUpdaterArtifacts);
                }
                const deepLinkSchemes = content.plugins?.['deep-link']?.desktop?.schemes ||
                    content.plugins?.['deep-link']?.schemes;
                if (Array.isArray(deepLinkSchemes)) {
                    urlSchemes = deepLinkSchemes.map(String);
                }
                break;
            }
            catch {
                // ignore parse errors
            }
        }
    }
    // 2. Check src-tauri/Cargo.toml for binary package name
    const cargoTomlPath = node_path_1.default.join(cwd, 'src-tauri', 'Cargo.toml');
    if (!cargoBinName && node_fs_1.default.existsSync(cargoTomlPath)) {
        try {
            const cargoContent = node_fs_1.default.readFileSync(cargoTomlPath, 'utf8');
            const nameMatch = cargoContent.match(/^\s*name\s*=\s*"([^"]+)"/m);
            if (nameMatch && nameMatch[1]) {
                cargoBinName = nameMatch[1];
            }
        }
        catch {
            // ignore
        }
    }
    // 3. Check package.json & optional "installer" config key
    let userConfig = {};
    const pkgPath = node_path_1.default.join(cwd, 'package.json');
    if (node_fs_1.default.existsSync(pkgPath)) {
        try {
            const pkg = JSON.parse(node_fs_1.default.readFileSync(pkgPath, 'utf8'));
            if (pkg.name && appName === 'MyTauriApp') {
                appName = pkg.name;
            }
            if (pkg.version && version === '1.0.0') {
                version = pkg.version;
            }
            if (pkg.author && publisher === 'Tauri Developer') {
                publisher = typeof pkg.author === 'string' ? pkg.author : pkg.author.name || publisher;
            }
            if (pkg.installer && typeof pkg.installer === 'object') {
                userConfig = { ...userConfig, ...pkg.installer };
            }
        }
        catch {
            // ignore
        }
    }
    // 4. Check tci.config.json
    const tciJsonPath = node_path_1.default.join(cwd, 'tci.config.json');
    if (node_fs_1.default.existsSync(tciJsonPath)) {
        try {
            const parsed = JSON.parse(node_fs_1.default.readFileSync(tciJsonPath, 'utf8'));
            userConfig = { ...userConfig, ...parsed };
        }
        catch {
            // ignore
        }
    }
    if (userConfig.productName || userConfig.appName) {
        appName = userConfig.productName || userConfig.appName;
    }
    if (userConfig.version)
        version = userConfig.version;
    if (userConfig.identifier || userConfig.appId) {
        identifier = userConfig.identifier || userConfig.appId;
    }
    if (userConfig.publisher)
        publisher = userConfig.publisher;
    if (userConfig.mainBinaryName || userConfig.executableName) {
        cargoBinName = userConfig.mainBinaryName || userConfig.executableName;
    }
    if (userConfig.install?.mode || userConfig.installMode) {
        installMode = userConfig.install?.mode || userConfig.installMode;
    }
    if (userConfig.install?.shortcuts?.startMenuFolder) {
        startMenuFolder = userConfig.install.shortcuts.startMenuFolder;
    }
    if (userConfig.sign?.command)
        signCommand = userConfig.sign.command;
    if (userConfig.sign?.certificateThumbprint) {
        certificateThumbprint = userConfig.sign.certificateThumbprint;
    }
    if (userConfig.sign?.timestampUrl)
        timestampUrl = userConfig.sign.timestampUrl;
    if (userConfig.sign?.pfxPath)
        signPfxPath = userConfig.sign.pfxPath;
    if (userConfig.sign?.passwordEnv)
        signPasswordEnv = userConfig.sign.passwordEnv;
    if (userConfig.sign?.requireAuthenticode) {
        requireAuthenticode = Boolean(userConfig.sign.requireAuthenticode);
    }
    if (userConfig.sign?.ed25519PrivateKeyPath) {
        ed25519PrivateKeyPath = userConfig.sign.ed25519PrivateKeyPath;
    }
    if (userConfig.sign?.ed25519PrivateKeyEnv) {
        ed25519PrivateKeyEnv = userConfig.sign.ed25519PrivateKeyEnv;
    }
    if (userConfig.sign?.ed25519PublicKeyHex) {
        ed25519PublicKeyHex = userConfig.sign.ed25519PublicKeyHex;
    }
    if (userConfig.sign?.mlDsa65SeedPath) {
        mlDsa65SeedPath = userConfig.sign.mlDsa65SeedPath;
    }
    if (userConfig.sign?.mlDsa65SeedEnv) {
        mlDsa65SeedEnv = userConfig.sign.mlDsa65SeedEnv;
    }
    if (userConfig.sign?.mlDsa65PublicKeySha256) {
        mlDsa65PublicKeySha256 = userConfig.sign.mlDsa65PublicKeySha256;
    }
    if (Array.isArray(userConfig.certificates)) {
        certificates = userConfig.certificates.filter((c) => Boolean(c && c.path));
    }
    let licenseText;
    const licenseCandidate = userConfig.install?.license
        ? node_path_1.default.resolve(cwd, userConfig.install.license)
        : node_path_1.default.join(cwd, 'LICENSE');
    if (node_fs_1.default.existsSync(licenseCandidate) && node_fs_1.default.statSync(licenseCandidate).isFile()) {
        try {
            licenseText = node_fs_1.default.readFileSync(licenseCandidate, 'utf8');
        }
        catch {
            // ignore
        }
    }
    const baseExe = cargoBinName
        ? cargoBinName
        : appName.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const cleanExeName = baseExe.endsWith('.exe') ? baseExe : `${baseExe}.exe`;
    const uiRoot = userConfig.ui?.root || userConfig.uiRoot || './installer';
    const uiOutDir = userConfig.ui?.outDir || node_path_1.default.join(uiRoot, 'dist');
    const outputDir = userConfig.output || './dist';
    return {
        appName,
        version,
        identifier,
        executableName: cleanExeName,
        publisher,
        installMode,
        defaultInstallDir: userConfig.install?.defaultDir,
        allowDowngrade: userConfig.install?.allowDowngrade ?? false,
        createDesktopShortcut: userConfig.install?.shortcuts?.desktop ?? true,
        createStartMenuShortcut: userConfig.install?.shortcuts?.startMenu ?? true,
        startMenuFolder,
        autostart: userConfig.install?.autostart ?? 'ask',
        runAfterInstall: userConfig.install?.runAfterInstall ?? true,
        licenseText,
        addToPath: userConfig.install?.addToPath ?? false,
        compression: userConfig.compression ?? 'zstd',
        obfuscate: userConfig.obfuscate ?? true,
        uiRoot,
        uiOutDir,
        outputDir,
        resources,
        externalBin,
        fileAssociations,
        urlSchemes,
        certificates,
        signCommand,
        certificateThumbprint,
        timestampUrl,
        signPfxPath,
        signPasswordEnv,
        requireAuthenticode,
        ed25519PrivateKeyPath,
        ed25519PrivateKeyEnv,
        ed25519PublicKeyHex,
        mlDsa65SeedPath,
        mlDsa65SeedEnv,
        mlDsa65PublicKeySha256,
        createUpdaterArtifacts,
        windowFrame: userConfig.ui?.window?.frame ?? false,
    };
}
