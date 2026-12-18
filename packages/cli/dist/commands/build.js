"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.validatePrivateKeyFileHygiene = validatePrivateKeyFileHygiene;
exports.resolveAndValidateSigningKey = resolveAndValidateSigningKey;
exports.resolveTauriUpdaterSignature = resolveTauriUpdaterSignature;
exports.syncAppIconsToInstaller = syncAppIconsToInstaller;
exports.runBuild = runBuild;
exports.resolveOrBuildRuntimeExecutable = resolveOrBuildRuntimeExecutable;
exports.signExecutableIfConfigured = signExecutableIfConfigured;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const picocolors_1 = __importDefault(require("picocolors"));
const archiver_1 = require("../utils/archiver");
const config_1 = require("../utils/config");
const exec_1 = require("../utils/exec");
const obfuscator_1 = require("../utils/obfuscator");
const sfx_1 = require("../utils/sfx");
const cert_1 = require("./cert");
const init_1 = require("./init");
function validatePrivateKeyFileHygiene(filePath, cwd) {
    if (!node_fs_1.default.existsSync(filePath)) {
        throw new Error(`Signing secret file not found: ${filePath}`);
    }
    const st = node_fs_1.default.lstatSync(filePath);
    if (st.isSymbolicLink()) {
        throw new Error(`SECURITY: Refusing to read signing key/seed through a symbolic link: ${filePath}`);
    }
    if (!st.isFile()) {
        throw new Error(`SECURITY: Signing key/seed path is not a regular file: ${filePath}`);
    }
    if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
        console.warn(picocolors_1.default.yellow(`  ⚠ Security Warning: Private signing secret '${filePath}' has group/world permissions (${(st.mode & 0o777).toString(8)}). Restrict with 'chmod 600'.`));
    }
    if (cwd) {
        const tracked = (0, exec_1.tryExecOutput)('git', ['ls-files', '--error-unmatch', filePath], cwd);
        if (tracked && tracked.length > 0) {
            throw new Error(`SECURITY: Private signing secret '${filePath}' is tracked by git! Remove it with 'git rm --cached' and rotate your signing key immediately.`);
        }
    }
}
function resolveAndValidateSigningKey(cwd, appConfig, options = {}) {
    let signingPrivateKeyPem;
    const envKeyName = appConfig.ed25519PrivateKeyEnv || 'TCI_SIGNING_PRIVATE_KEY';
    if (process.env[envKeyName]?.trim()) {
        signingPrivateKeyPem = process.env[envKeyName].trim();
    }
    else if (appConfig.ed25519PrivateKeyPath) {
        const resolvedKeyPath = node_path_1.default.resolve(cwd, appConfig.ed25519PrivateKeyPath);
        if (!node_fs_1.default.existsSync(resolvedKeyPath)) {
            throw new Error(`Ed25519 signing private key file not found: ${resolvedKeyPath}`);
        }
        validatePrivateKeyFileHygiene(resolvedKeyPath, cwd);
        signingPrivateKeyPem = node_fs_1.default.readFileSync(resolvedKeyPath, 'utf8');
    }
    let mlDsa65SeedHex;
    const pqSeedEnvName = appConfig.mlDsa65SeedEnv || 'TCI_SIGNING_MLDSA65_SEED';
    if (process.env[pqSeedEnvName]?.trim()) {
        mlDsa65SeedHex = process.env[pqSeedEnvName].trim();
    }
    else if (appConfig.mlDsa65SeedPath) {
        const resolvedSeedPath = node_path_1.default.resolve(cwd, appConfig.mlDsa65SeedPath);
        if (!node_fs_1.default.existsSync(resolvedSeedPath)) {
            throw new Error(`ML-DSA-65 signing seed file not found: ${resolvedSeedPath}`);
        }
        validatePrivateKeyFileHygiene(resolvedSeedPath, cwd);
        mlDsa65SeedHex = node_fs_1.default.readFileSync(resolvedSeedPath, 'utf8').trim();
    }
    const configuredPubkey = appConfig.ed25519PublicKeyHex?.trim().toLowerCase();
    const configuredPqSha = appConfig.mlDsa65PublicKeySha256?.trim().toLowerCase();
    if (!mlDsa65SeedHex && configuredPqSha) {
        throw new Error(`mlDsa65PublicKeySha256 is configured (${configuredPqSha}), but no ML-DSA-65 seed (${pqSeedEnvName} or sign.mlDsa65SeedPath) was provided.`);
    }
    if (!signingPrivateKeyPem) {
        if (mlDsa65SeedHex) {
            throw new Error(`ML-DSA-65 seed is configured, but no Ed25519 private signing key (${envKeyName} or sign.ed25519PrivateKeyPath) was provided. SFX V4 hybrid signing requires both keys.`);
        }
        if (configuredPubkey) {
            throw new Error(`ed25519PublicKeyHex is configured (${configuredPubkey}), but no Ed25519 private signing key (${envKeyName} or sign.ed25519PrivateKeyPath) was provided.`);
        }
        if (options.requireKey) {
            throw new Error(`Release builds require an Ed25519 publisher signing key (${envKeyName} or sign.ed25519PrivateKeyPath). Run 'tci cert keygen' (or 'tci cert keygen --hybrid') to generate one.`);
        }
        return {};
    }
    const derivedPubkeyHex = (0, sfx_1.extractRawEd25519PublicKey)(signingPrivateKeyPem)
        .toString('hex')
        .toLowerCase();
    if (configuredPubkey && configuredPubkey !== derivedPubkeyHex) {
        throw new Error(`Ed25519 public key mismatch: configured ed25519PublicKeyHex (${configuredPubkey}) does not match key derived from private signing key (${derivedPubkeyHex}).`);
    }
    let derivedPqPubkeySha256Hex;
    if (mlDsa65SeedHex) {
        const derivedPq = (0, sfx_1.deriveMlDsa65FromSeedHex)(mlDsa65SeedHex);
        mlDsa65SeedHex = derivedPq.seedBytes.toString('hex');
        derivedPqPubkeySha256Hex = derivedPq.publicKeySha256Hex.toLowerCase();
        if (configuredPqSha && configuredPqSha !== derivedPqPubkeySha256Hex) {
            throw new Error(`ML-DSA-65 public key SHA-256 mismatch: configured mlDsa65PublicKeySha256 (${configuredPqSha}) does not match key derived from ML-DSA-65 seed (${derivedPqPubkeySha256Hex}).`);
        }
    }
    return {
        signingPrivateKeyPem,
        derivedPubkeyHex,
        mlDsa65SeedHex,
        derivedPqPubkeySha256Hex,
    };
}
async function resolveTauriUpdaterSignature(setupExePath, cwd) {
    const sigPath = `${setupExePath}.sig`;
    if (node_fs_1.default.existsSync(sigPath)) {
        const existing = node_fs_1.default.readFileSync(sigPath, 'utf8').trim();
        if (existing.length > 0) {
            return existing;
        }
    }
    if (!process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) {
        return undefined;
    }
    const tauriCli = (0, exec_1.resolveTauriCliCommand)([cwd]);
    try {
        if (tauriCli) {
            await (0, exec_1.runProcess)(tauriCli.command, [...tauriCli.prefixArgs, 'signer', 'sign', setupExePath], {
                cwd,
            });
        }
    }
    catch {
        return undefined;
    }
    if (node_fs_1.default.existsSync(sigPath)) {
        const generated = node_fs_1.default.readFileSync(sigPath, 'utf8').trim();
        if (generated.length > 0) {
            return generated;
        }
    }
    return undefined;
}
function resolveCargoTargetDir(cargoDir) {
    const metaJson = (0, exec_1.tryExecOutput)('cargo', ['metadata', '--format-version', '1', '--no-deps'], cargoDir);
    if (metaJson) {
        try {
            const parsed = JSON.parse(metaJson);
            if (parsed.target_directory && node_fs_1.default.existsSync(parsed.target_directory)) {
                return parsed.target_directory;
            }
        }
        catch {
            // ignore
        }
    }
    return node_path_1.default.join(cargoDir, 'target');
}
function resolveHostTargetTriple(archOverride) {
    if (archOverride === 'arm64' || archOverride === 'aarch64-pc-windows-msvc') {
        return 'aarch64-pc-windows-msvc';
    }
    if (archOverride === 'x86' || archOverride === 'i686-pc-windows-msvc') {
        return 'i686-pc-windows-msvc';
    }
    if (archOverride === 'x64' || archOverride === 'x86_64-pc-windows-msvc') {
        return 'x86_64-pc-windows-msvc';
    }
    const rustcInfo = (0, exec_1.tryExecOutput)('rustc', ['-vV']);
    if (rustcInfo) {
        const match = rustcInfo.match(/^host:\s*(\S+)/m);
        if (match?.[1])
            return match[1];
    }
    return 'x86_64-pc-windows-msvc';
}
function stageApplicationPayload(cwd, appConfig, releaseDir, stageDir, targetTriple, isRelease = true) {
    if (node_fs_1.default.existsSync(stageDir)) {
        node_fs_1.default.rmSync(stageDir, { recursive: true, force: true });
    }
    node_fs_1.default.mkdirSync(stageDir, { recursive: true });
    const stagedFiles = [];
    const stagedCertificates = [];
    let totalUncompressedBytes = 0;
    let mainBinaryStaged = false;
    const copyIntoStage = (srcFile, relDest) => {
        if (!node_fs_1.default.existsSync(srcFile) || !node_fs_1.default.statSync(srcFile).isFile())
            return false;
        const destPath = node_path_1.default.join(stageDir, relDest);
        node_fs_1.default.mkdirSync(node_path_1.default.dirname(destPath), { recursive: true });
        node_fs_1.default.copyFileSync(srcFile, destPath);
        const size = node_fs_1.default.statSync(srcFile).size;
        totalUncompressedBytes += size;
        stagedFiles.push({ relPath: relDest.replace(/\\/g, '/'), size });
        return true;
    };
    if (releaseDir && node_fs_1.default.existsSync(releaseDir)) {
        // 1. Stage main application binary
        const expectedMainExe = node_path_1.default.join(releaseDir, appConfig.executableName);
        if (copyIntoStage(expectedMainExe, appConfig.executableName)) {
            mainBinaryStaged = true;
        }
        else {
            // Fallback: find the primary non-installer executable in releaseDir
            const entries = node_fs_1.default.readdirSync(releaseDir, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.isFile() &&
                    entry.name.toLowerCase().endsWith('.exe') &&
                    !entry.name.includes('-installer') &&
                    !entry.name.includes('tci-runtime') &&
                    !entry.name.includes('uninstall') &&
                    !entry.name.startsWith('build-script')) {
                    if (copyIntoStage(node_path_1.default.join(releaseDir, entry.name), entry.name)) {
                        appConfig.executableName = entry.name;
                        mainBinaryStaged = true;
                        break;
                    }
                }
            }
        }
        // 2. Stage runtime DLLs (e.g., WebView2Loader.dll, ffmpeg.dll) next to the main binary
        const entries = node_fs_1.default.readdirSync(releaseDir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isFile() && entry.name.toLowerCase().endsWith('.dll')) {
                copyIntoStage(node_path_1.default.join(releaseDir, entry.name), entry.name);
            }
        }
    }
    // 3. Stage `bundle.externalBin` sidecars (stripping `-${targetTriple}` suffix per Tauri convention)
    const mainTauriDir = node_path_1.default.join(cwd, 'src-tauri');
    for (const extBin of appConfig.externalBin) {
        const cleanRel = extBin.replace(/\.exe$/i, '');
        const withTriple = node_path_1.default.resolve(mainTauriDir, `${cleanRel}-${targetTriple}.exe`);
        const plain = node_path_1.default.resolve(mainTauriDir, `${cleanRel}.exe`);
        const destName = `${node_path_1.default.basename(cleanRel)}.exe`;
        if (node_fs_1.default.existsSync(withTriple)) {
            copyIntoStage(withTriple, destName);
        }
        else if (node_fs_1.default.existsSync(plain)) {
            copyIntoStage(plain, destName);
        }
    }
    // 4. Stage `bundle.resources`
    if (Array.isArray(appConfig.resources)) {
        for (const resItem of appConfig.resources) {
            const srcPath = node_path_1.default.resolve(mainTauriDir, resItem);
            if (node_fs_1.default.existsSync(srcPath)) {
                if (node_fs_1.default.statSync(srcPath).isFile()) {
                    copyIntoStage(srcPath, node_path_1.default.basename(srcPath));
                }
                else if (node_fs_1.default.statSync(srcPath).isDirectory()) {
                    copyDirIntoStage(srcPath, node_path_1.default.basename(srcPath), copyIntoStage);
                }
            }
        }
    }
    else if (appConfig.resources && typeof appConfig.resources === 'object') {
        for (const [srcRel, destRel] of Object.entries(appConfig.resources)) {
            const srcPath = node_path_1.default.resolve(mainTauriDir, srcRel);
            if (node_fs_1.default.existsSync(srcPath)) {
                if (node_fs_1.default.statSync(srcPath).isFile()) {
                    copyIntoStage(srcPath, destRel);
                }
                else if (node_fs_1.default.statSync(srcPath).isDirectory()) {
                    copyDirIntoStage(srcPath, destRel, copyIntoStage);
                }
            }
        }
    }
    // 5. Validate and stage configured code-signing/trust certificates into `.tci/certs/`
    for (const [idx, cert] of (appConfig.certificates || []).entries()) {
        const srcCertPath = node_path_1.default.resolve(cwd, cert.path);
        if (!node_fs_1.default.existsSync(srcCertPath) || !node_fs_1.default.statSync(srcCertPath).isFile()) {
            throw new Error(`Configured certificate file not found: ${cert.path}`);
        }
        const parsedCert = (0, cert_1.parseCertificateFile)(srcCertPath);
        const configuredThumbprint = cert.sha256Thumbprint
            ? cert.sha256Thumbprint.replace(/[\s:]/g, '').toLowerCase()
            : '';
        if (isRelease && !configuredThumbprint) {
            throw new Error(`Certificate ${cert.path} is missing required 'sha256Thumbprint' pin in tci.config.json. Run 'tci cert check ${cert.path}' to inspect its SHA-256 thumbprint.`);
        }
        if (configuredThumbprint && configuredThumbprint !== parsedCert.sha256Thumbprint) {
            throw new Error(`Certificate SHA-256 thumbprint mismatch for ${cert.path}: config=${configuredThumbprint}, actual=${parsedCert.sha256Thumbprint}`);
        }
        const relCertDest = `.tci/certs/${idx}-${node_path_1.default.basename(srcCertPath)}`;
        copyIntoStage(srcCertPath, relCertDest);
        stagedCertificates.push({
            path: relCertDest,
            store: cert.store || 'TrustedPublisher',
            scope: cert.scope || 'currentUser',
            sha256Thumbprint: configuredThumbprint || parsedCert.sha256Thumbprint,
            removeOnUninstall: Boolean(cert.removeOnUninstall),
            allowRootCa: Boolean(cert.allowRootCa),
        });
    }
    // 6. If running in --skip-app-build demo mode and no binary exists yet, create a valid demo stub
    if (!mainBinaryStaged) {
        const stubExe = node_path_1.default.join(stageDir, appConfig.executableName);
        const stubContent = Buffer.alloc(64 * 1024, 'MZ_TAURI_APPLICATION_PAYLOAD_DEMO');
        node_fs_1.default.writeFileSync(stubExe, stubContent);
        totalUncompressedBytes += stubContent.length;
        stagedFiles.push({ relPath: appConfig.executableName, size: stubContent.length });
    }
    return { totalUncompressedBytes, stagedFiles, stagedCertificates };
}
function copyDirIntoStage(srcDir, destRelPrefix, copyIntoStage) {
    const entries = node_fs_1.default.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
        const fullSrc = node_path_1.default.join(srcDir, entry.name);
        const relTarget = node_path_1.default.join(destRelPrefix, entry.name);
        if (entry.isDirectory()) {
            copyDirIntoStage(fullSrc, relTarget, copyIntoStage);
        }
        else if (entry.isFile()) {
            copyIntoStage(fullSrc, relTarget);
        }
    }
}
function syncAppIconsToInstaller(cwd, installerDir) {
    const userIconsDir = node_path_1.default.join(cwd, 'src-tauri', 'icons');
    const installerIconsDir = node_path_1.default.join(installerDir, 'src-tauri', 'icons');
    if (!node_fs_1.default.existsSync(userIconsDir) || !node_fs_1.default.existsSync(installerIconsDir)) {
        return false;
    }
    let copied = false;
    for (const iconFile of ['icon.ico', '32x32.png', '128x128.png', '128x128@2x.png']) {
        const srcIcon = node_path_1.default.join(userIconsDir, iconFile);
        if (node_fs_1.default.existsSync(srcIcon)) {
            try {
                node_fs_1.default.copyFileSync(srcIcon, node_path_1.default.join(installerIconsDir, iconFile));
                copied = true;
            }
            catch {
                // ignore copy errors
            }
        }
    }
    return copied;
}
async function runBuild(options) {
    const startTime = Date.now();
    const { projectRoot: cwd, resolvedFromParent } = (0, config_1.resolveProjectRoot)(process.cwd());
    if (resolvedFromParent) {
        console.log(picocolors_1.default.gray(`  ℹ Detected project root at parent directory: ${cwd}`));
    }
    let appConfig = (0, config_1.detectAppConfig)(cwd);
    const installerDir = node_path_1.default.resolve(cwd, appConfig.uiRoot || './installer');
    if (!node_fs_1.default.existsSync(installerDir)) {
        console.error(picocolors_1.default.red(`❌ No '${appConfig.uiRoot}' directory found in ${cwd}`));
        console.error(picocolors_1.default.yellow(`Run '${picocolors_1.default.bold('tauri-custom-installer init')}' first.`));
        process.exit(1);
    }
    // Automatically propagate updated application icons to installer/src-tauri/icons if present
    syncAppIconsToInstaller(cwd, installerDir);
    const isRelease = options.debug ? false : options.release !== false;
    const profileDirName = isRelease ? 'release' : 'debug';
    const targetTriple = resolveHostTargetTriple(options.arch);
    const archLabel = targetTriple.startsWith('arm64') || targetTriple.startsWith('aarch64')
        ? 'arm64'
        : targetTriple.startsWith('i686')
            ? 'x86'
            : 'x64';
    const pm = (0, config_1.detectPackageManager)(cwd);
    const envKeyName = appConfig.ed25519PrivateKeyEnv || 'TCI_SIGNING_PRIVATE_KEY';
    const pqSeedEnvName = appConfig.mlDsa65SeedEnv || 'TCI_SIGNING_MLDSA65_SEED';
    const hasAnySigningConfig = Boolean(process.env[envKeyName]?.trim()) ||
        Boolean(appConfig.ed25519PrivateKeyPath) ||
        Boolean(appConfig.ed25519PublicKeyHex) ||
        Boolean(process.env[pqSeedEnvName]?.trim()) ||
        Boolean(appConfig.mlDsa65SeedPath) ||
        Boolean(appConfig.mlDsa65PublicKeySha256);
    if (isRelease &&
        !options.dryRun &&
        !hasAnySigningConfig &&
        (options.autoKeygen || (!process.env.CI && process.env.TCI_NO_AUTO_KEYGEN !== '1'))) {
        const useHybrid = options.hybrid !== false;
        const keys = (0, cert_1.provisionSigningKeys)({
            projectRoot: cwd,
            outDir: './certs',
            hybrid: useHybrid,
            writeConfig: true,
            force: false,
            reuseExisting: true,
        });
        const modeLabel = keys.mlDsa65PublicKeySha256Hex
            ? 'Hybrid Ed25519 + ML-DSA-65 (SFX V4)'
            : 'Ed25519 (SFX V3)';
        console.log(picocolors_1.default.yellow(`\n🔐 No signing keys configured — provisioned ${modeLabel} keys in ./certs & updated tci.config.json ("sign")`));
        appConfig = (0, config_1.detectAppConfig)(cwd);
    }
    const { signingPrivateKeyPem, derivedPubkeyHex, mlDsa65SeedHex, derivedPqPubkeySha256Hex, } = options.dryRun
        ? resolveAndValidateSigningKey(cwd, appConfig, { requireKey: false })
        : resolveAndValidateSigningKey(cwd, appConfig, { requireKey: isRelease });
    console.log(picocolors_1.default.cyan(`\n📦 Building Custom Installer for ${picocolors_1.default.bold(appConfig.appName)} (v${appConfig.version}, ${archLabel}, ${profileDirName})`));
    // Step 1: Build the main application if not skipped
    const mainTauriDir = node_path_1.default.join(cwd, 'src-tauri');
    if (!options.skipAppBuild && !options.dryRun && node_fs_1.default.existsSync(mainTauriDir)) {
        console.log(picocolors_1.default.blue(`\n[1/4] Compiling main application (${profileDirName})...`));
        await buildMainTauriApp(cwd, mainTauriDir, pm, isRelease);
    }
    else {
        console.log(picocolors_1.default.gray(`\n[1/4] Skipping main app compilation (${options.dryRun ? '--dry-run' : '--skip-app-build'})`));
    }
    // Step 2: Locate compiled binary files & stage payload
    console.log(picocolors_1.default.blue(`\n[2/4] Staging & compressing application payload...`));
    let releaseDir = null;
    if (node_fs_1.default.existsSync(mainTauriDir)) {
        const cargoTarget = resolveCargoTargetDir(mainTauriDir);
        const candidates = [
            node_path_1.default.join(cargoTarget, targetTriple, profileDirName),
            node_path_1.default.join(cargoTarget, profileDirName),
        ];
        for (const c of candidates) {
            if (node_fs_1.default.existsSync(c)) {
                releaseDir = c;
                break;
            }
        }
    }
    const stageDir = node_path_1.default.join(installerDir, '.payload_staging');
    const { totalUncompressedBytes, stagedFiles, stagedCertificates } = stageApplicationPayload(cwd, appConfig, releaseDir, stageDir, targetTriple, isRelease);
    if (options.dryRun) {
        console.log(picocolors_1.default.cyan(`\n📋 Dry-Run Payload File Manifest (${stagedFiles.length} files):`));
        for (const f of stagedFiles) {
            console.log(`  - ${picocolors_1.default.bold(f.relPath)} (${(f.size / 1024).toFixed(1)} KB)`);
        }
        console.log(picocolors_1.default.green(`\nTotal Uncompressed Payload: ${(totalUncompressedBytes / (1024 * 1024)).toFixed(2)} MB\n`));
        node_fs_1.default.rmSync(stageDir, { recursive: true, force: true });
        return;
    }
    // Sync updated metadata and requiredBytes to installer/src/installer.config.json
    const installerConfigPath = node_path_1.default.join(installerDir, 'src', 'installer.config.json');
    if (node_fs_1.default.existsSync(node_path_1.default.dirname(installerConfigPath))) {
        const configData = {
            appName: appConfig.appName,
            appId: appConfig.identifier,
            appVersion: appConfig.version,
            publisher: appConfig.publisher,
            executableName: appConfig.executableName,
            requiredBytes: Math.max(totalUncompressedBytes, 15 * 1024 * 1024),
        };
        node_fs_1.default.writeFileSync(installerConfigPath, JSON.stringify(configData, null, 2));
    }
    const preferZstd = appConfig.compression !== 'zip';
    const payloadDir = node_path_1.default.join(installerDir, '.tci');
    node_fs_1.default.mkdirSync(payloadDir, { recursive: true });
    const payloadArchivePath = node_path_1.default.join(payloadDir, preferZstd ? 'app_payload.tar.zst' : 'app_payload.zip');
    const archiveResult = await (0, archiver_1.createPayloadArchiveDetailed)(stageDir, payloadArchivePath, preferZstd);
    console.log(picocolors_1.default.green(`✔ Payload archived (${archiveResult.format}): ${(archiveResult.compressedBytes / 1024).toFixed(1)} KB (${archiveResult.fileCount} files)`));
    // Step 3: Build installer frontend UI & pack ui.zip
    console.log(picocolors_1.default.blue(`\n[3/4] Building installer frontend UI...`));
    const installerPm = (0, config_1.detectPackageManager)(installerDir);
    if (!node_fs_1.default.existsSync(node_path_1.default.join(installerDir, 'node_modules'))) {
        throw new Error(`Missing installer dependencies (${node_path_1.default.join(installerDir, 'node_modules')}). Run 'cd ${appConfig.uiRoot || './installer'} && ${installerPm} install' first.`);
    }
    await (0, exec_1.runProcess)(installerPm, ['run', 'build'], { cwd: installerDir });
    const uiDistDir = node_path_1.default.resolve(cwd, appConfig.uiOutDir || node_path_1.default.join(installerDir, 'dist'));
    const shouldArmorAndObfuscate = isRelease && appConfig.obfuscate !== false;
    if (shouldArmorAndObfuscate && node_fs_1.default.existsSync(uiDistDir)) {
        const obf = (0, obfuscator_1.obfuscateUiBundleDirectory)(uiDistDir);
        console.log(picocolors_1.default.green(`✔ Release UI obfuscated (${obf.filesProcessed} files, ${obf.stringsEncoded} strings encoded, ${obf.sourcemapsRemoved} source maps stripped)`));
    }
    // Expose the app logo to the installer/uninstaller UI as `/app-icon.png`
    const logoPng = resolveSetupLogoPng(cwd, installerDir);
    if (logoPng && node_fs_1.default.existsSync(uiDistDir)) {
        node_fs_1.default.copyFileSync(logoPng, node_path_1.default.join(uiDistDir, 'app-icon.png'));
    }
    const uiZipPath = node_path_1.default.join(payloadDir, 'ui.zip');
    let uiZipBytes = 0;
    if (node_fs_1.default.existsSync(uiDistDir)) {
        uiZipBytes = await (0, archiver_1.createZipArchive)(uiDistDir, uiZipPath);
    }
    // Step 4: Resolve or compile runtime stub and assemble single-file SFX executable
    console.log(picocolors_1.default.blue(`\n[4/4] Assembling standalone setup executable...`));
    const runtimeExePath = await resolveOrBuildRuntimeExecutable(cwd, installerDir, appConfig, isRelease, derivedPubkeyHex, derivedPqPubkeySha256Hex);
    const outputDist = node_path_1.default.resolve(cwd, appConfig.outputDir || './dist');
    node_fs_1.default.mkdirSync(outputDist, { recursive: true });
    const setupExeName = `${appConfig.appName.replace(/\s+/g, '-')}-Setup-${appConfig.version}-${archLabel}.exe`;
    const finalSetupPath = node_path_1.default.join(outputDist, setupExeName);
    // Also write backward-compatible name `<App>-Setup-v<version>.exe`
    const compatSetupName = `${appConfig.appName.replace(/\s+/g, '-')}-Setup-v${appConfig.version}.exe`;
    const compatSetupPath = node_path_1.default.join(outputDist, compatSetupName);
    const embeddedManifest = {
        appName: appConfig.appName,
        appId: appConfig.identifier,
        version: appConfig.version,
        publisher: appConfig.publisher,
        executableName: appConfig.executableName,
        installMode: appConfig.installMode,
        defaultInstallDir: appConfig.defaultInstallDir ?? null,
        allowDowngrade: appConfig.allowDowngrade,
        createDesktopShortcut: appConfig.createDesktopShortcut,
        createStartMenuShortcut: appConfig.createStartMenuShortcut,
        startMenuFolder: appConfig.startMenuFolder ?? null,
        autostart: appConfig.autostart,
        runAfterInstall: appConfig.runAfterInstall,
        licenseText: appConfig.licenseText ?? null,
        uncompressedSizeBytes: archiveResult.uncompressedBytes,
        compressedSizeBytes: archiveResult.compressedBytes,
        fileCount: archiveResult.fileCount,
        payloadFormat: archiveResult.format,
        urlSchemes: appConfig.urlSchemes,
        fileAssociations: appConfig.fileAssociations,
        components: [],
        addToPath: appConfig.addToPath,
        certificates: stagedCertificates,
        windowFrame: appConfig.windowFrame,
    };
    const sfxResult = (0, sfx_1.buildSfxExecutable)({
        runtimeExePath,
        iconPath: resolveSetupIconPath(cwd, installerDir),
        uiZipPath: uiZipBytes > 0 ? uiZipPath : null,
        payloadPath: payloadArchivePath,
        manifest: embeddedManifest,
        outputExePath: finalSetupPath,
        armor: shouldArmorAndObfuscate,
        signingPrivateKeyPem,
        mlDsa65SeedHex,
        allowUnsignedLegacy: false,
        verifyRuntimePin: Boolean(derivedPubkeyHex),
    });
    if (compatSetupPath !== finalSetupPath) {
        node_fs_1.default.copyFileSync(finalSetupPath, compatSetupPath);
    }
    // Optional / Mandatory Code Signing
    const hasAuthenticodeConfig = Boolean(appConfig.signCommand || appConfig.certificateThumbprint || appConfig.signPfxPath);
    const mustAuthenticode = isRelease &&
        (Boolean(options.requireAuthenticode) ||
            Boolean(appConfig.requireAuthenticode) ||
            process.env.TCI_REQUIRE_AUTHENTICODE === '1');
    if (mustAuthenticode && (options.sign === false || !hasAuthenticodeConfig)) {
        throw new Error('Authenticode signing is required (--require-authenticode / sign.requireAuthenticode / TCI_REQUIRE_AUTHENTICODE=1), but no sign.command, sign.certificateThumbprint, or sign.pfxPath is configured.');
    }
    let signStatus = 'Unsigned (no signCommand, PFX, or thumbprint configured)';
    if (options.sign !== false && hasAuthenticodeConfig) {
        signStatus = await signExecutableIfConfigured(cwd, finalSetupPath, appConfig);
        if (compatSetupPath !== finalSetupPath) {
            node_fs_1.default.copyFileSync(finalSetupPath, compatSetupPath);
        }
    }
    const finalSetupSha256Hex = node_crypto_1.default
        .createHash('sha256')
        .update(node_fs_1.default.readFileSync(finalSetupPath))
        .digest('hex');
    // Optional Updater Artifact (`latest.json`)
    if (appConfig.createUpdaterArtifacts) {
        const minisignSignature = await resolveTauriUpdaterSignature(finalSetupPath, cwd);
        if (!minisignSignature) {
            console.log(picocolors_1.default.yellow('  ⚠ Updater latest.json: no Tauri minisign .sig found (set TAURI_SIGNING_PRIVATE_KEY or sign with `tauri signer sign`); omitting `signature` rather than writing raw SHA-256.'));
        }
        const platformKey = `windows-${archLabel === 'arm64' ? 'aarch64' : archLabel === 'x86' ? 'i686' : 'x86_64'}`;
        const latestJson = {
            version: appConfig.version,
            notes: `${appConfig.appName} v${appConfig.version}`,
            pub_date: new Date().toISOString(),
            platforms: {
                [platformKey]: {
                    ...(minisignSignature ? { signature: minisignSignature } : {}),
                    sha256: finalSetupSha256Hex,
                    url: setupExeName,
                },
            },
        };
        node_fs_1.default.writeFileSync(node_path_1.default.join(outputDist, 'latest.json'), JSON.stringify(latestJson, null, 2));
    }
    // Clean temporary staging
    if (node_fs_1.default.existsSync(stageDir)) {
        node_fs_1.default.rmSync(stageDir, { recursive: true, force: true });
    }
    if (node_fs_1.default.existsSync(payloadDir)) {
        node_fs_1.default.rmSync(payloadDir, { recursive: true, force: true });
    }
    const ratio = archiveResult.uncompressedBytes > 0
        ? ((archiveResult.compressedBytes / archiveResult.uncompressedBytes) * 100).toFixed(1)
        : '100.0';
    const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(picocolors_1.default.green(`\n🎉 Custom Installer build complete in ${elapsedSec}s!`));
    console.log(picocolors_1.default.cyan(`┌──────────────────────────────────────────────────────────────`));
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('Output File:')}      ${picocolors_1.default.cyan(finalSetupPath)}`);
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('Payload Size:')}     ${(archiveResult.uncompressedBytes / 1024).toFixed(1)} KB → ${(archiveResult.compressedBytes / 1024).toFixed(1)} KB (${ratio}%, ${archiveResult.format})`);
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('UI Bundle Size:')}   ${(sfxResult.uiBytes / 1024).toFixed(1)} KB`);
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('SFX Protection:')}   ${sfxResult.isV4HybridSigned
        ? 'V4 Hybrid Ed25519 + FIPS 204 ML-DSA-65 Signed + V3 CTR Armor + UI Obfuscation'
        : sfxResult.isV3Signed
            ? 'V3 Ed25519 Signed + V3 CTR Armor + UI Obfuscation'
            : sfxResult.isV2Armored
                ? 'V2 SHA-256 CTR + UI Obfuscation'
                : 'V1 Plaintext'}`);
    if (stagedCertificates.length > 0) {
        console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('Certificates:')}     ${stagedCertificates.length} thumbprint-pinned`);
    }
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('Setup .exe Size:')}  ${(sfxResult.totalExeBytes / (1024 * 1024)).toFixed(2)} MB`);
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('Code Signing:')}     ${signStatus}`);
    console.log(`${picocolors_1.default.cyan('│')} ${picocolors_1.default.bold('SHA-256:')}          ${finalSetupSha256Hex}`);
    console.log(picocolors_1.default.cyan(`└──────────────────────────────────────────────────────────────\n`));
}
async function buildMainTauriApp(cwd, mainTauriDir, _pm, isRelease) {
    const tauriCli = (0, exec_1.resolveTauriCliCommand)([cwd]);
    const buildArgs = ['build', '--no-bundle', ...(isRelease ? [] : ['--debug'])];
    if (tauriCli) {
        await (0, exec_1.runProcess)(tauriCli.command, [...tauriCli.prefixArgs, ...buildArgs], { cwd });
        return;
    }
    // Fallback when neither @tauri-apps/cli nor cargo-tauri is installed:
    // Run `beforeBuildCommand` from tauri.conf.json first so frontend assets exist, then compile with cargo
    const tauriConfPath = node_path_1.default.join(mainTauriDir, 'tauri.conf.json');
    if (node_fs_1.default.existsSync(tauriConfPath)) {
        try {
            const conf = JSON.parse(node_fs_1.default.readFileSync(tauriConfPath, 'utf8'));
            const beforeBuild = conf.build?.beforeBuildCommand;
            if (typeof beforeBuild === 'string' && beforeBuild.trim().length > 0) {
                const parts = (0, exec_1.splitCommandLine)(beforeBuild.trim());
                if (parts.length > 0) {
                    await (0, exec_1.runProcess)(parts[0], parts.slice(1), { cwd });
                }
            }
        }
        catch {
            // ignore
        }
    }
    const cargoArgs = [
        'build',
        ...(isRelease ? ['--release'] : []),
        '--features',
        'tauri/custom-protocol',
    ];
    await (0, exec_1.runProcess)('cargo', cargoArgs, { cwd: mainTauriDir });
}
function resolveSetupIconPath(cwd, installerDir) {
    for (const dir of [
        node_path_1.default.join(cwd, 'src-tauri', 'icons'),
        node_path_1.default.join(installerDir, 'src-tauri', 'icons'),
    ]) {
        const ico = node_path_1.default.join(dir, 'icon.ico');
        if (node_fs_1.default.existsSync(ico) && node_fs_1.default.statSync(ico).size > 200)
            return ico;
    }
    return null;
}
function resolveSetupLogoPng(cwd, installerDir) {
    for (const dir of [
        node_path_1.default.join(cwd, 'src-tauri', 'icons'),
        node_path_1.default.join(installerDir, 'src-tauri', 'icons'),
    ]) {
        for (const name of ['128x128@2x.png', '128x128.png', 'icon.png']) {
            const f = node_path_1.default.join(dir, name);
            if (node_fs_1.default.existsSync(f) && node_fs_1.default.statSync(f).size > 200)
                return f;
        }
    }
    return null;
}
async function resolveOrBuildRuntimeExecutable(_cwd, installerDir, appConfig, isRelease, pinnedPubkeyHex, pinnedPqPubkeySha256Hex) {
    const profileDirName = isRelease ? 'release' : 'debug';
    if (isRelease && !pinnedPubkeyHex) {
        throw new Error('Release builds require a publisher Ed25519 key to compile or verify a pinned runtime.');
    }
    // 1. Explicit TCI_RUNTIME_PATH environment variable
    const envRuntime = process.env.TCI_RUNTIME_PATH?.trim();
    if (envRuntime) {
        if (!node_fs_1.default.existsSync(envRuntime)) {
            throw new Error(`TCI_RUNTIME_PATH points to a non-existent file: ${envRuntime}`);
        }
        if (pinnedPubkeyHex) {
            (0, sfx_1.verifyRuntimeBinaryPin)(envRuntime, pinnedPubkeyHex, pinnedPqPubkeySha256Hex);
        }
        return envRuntime;
    }
    const vendorRuntime = node_path_1.default.join((0, init_1.getCliRootDir)(), 'vendor', 'runtime', 'tci-runtime.exe');
    // 2. Reuse prebuilt vendor runtime only if pin matches (or unpinned in debug mode)
    if (node_fs_1.default.existsSync(vendorRuntime)) {
        if (pinnedPubkeyHex) {
            const info = (0, sfx_1.inspectRuntimePinnedPubkey)(vendorRuntime);
            const pqMatch = pinnedPqPubkeySha256Hex
                ? info.hasPqPin &&
                    info.requiresHybridV4 &&
                    info.pinnedPqPubkeySha256Hex === pinnedPqPubkeySha256Hex.toLowerCase()
                : !info.requiresHybridV4;
            if (info.hasPinMarker &&
                info.isPinned &&
                info.requiresPinnedV3 &&
                info.pinnedPubkeyHex === pinnedPubkeyHex.toLowerCase() &&
                pqMatch) {
                return vendorRuntime;
            }
        }
        else {
            return vendorRuntime;
        }
    }
    // 3. If installer/src-tauri exists, build (or recompile with pinned key) its runtime binary
    const installerTauriDir = node_path_1.default.join(installerDir, 'src-tauri');
    if (node_fs_1.default.existsSync(installerTauriDir)) {
        // Ensure placeholder payload exists for legacy build.rs if present
        const legacyPayloadDir = node_path_1.default.join(installerTauriDir, 'payload');
        node_fs_1.default.mkdirSync(legacyPayloadDir, { recursive: true });
        const legacyZip = node_path_1.default.join(legacyPayloadDir, 'app_payload.zip');
        if (!node_fs_1.default.existsSync(legacyZip)) {
            const emptyZip = Buffer.from([
                0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            ]);
            node_fs_1.default.writeFileSync(legacyZip, emptyZip);
        }
        const cargoToml = node_fs_1.default.readFileSync(node_path_1.default.join(installerTauriDir, 'Cargo.toml'), 'utf8');
        const pkgMatch = cargoToml.match(/^\s*name\s*=\s*"([^"]+)"/m);
        const exactBinName = pkgMatch?.[1] ? `${pkgMatch[1]}.exe` : null;
        const targetDir = resolveCargoTargetDir(installerTauriDir);
        const binDir = node_path_1.default.join(targetDir, profileDirName);
        if (!pinnedPubkeyHex) {
            const prebuiltRuntime = node_path_1.default.join(binDir, 'tci-runtime.exe');
            if (node_fs_1.default.existsSync(prebuiltRuntime)) {
                return prebuiltRuntime;
            }
        }
        else if (pinnedPqPubkeySha256Hex) {
            console.log(picocolors_1.default.cyan(`  🔒 Compiling hybrid publisher-pinned runtime (Ed25519=${pinnedPubkeyHex.slice(0, 12)}..., ML-DSA-65=${pinnedPqPubkeySha256Hex.slice(0, 12)}..., TCI_REQUIRE_HYBRID=1)...`));
        }
        else {
            console.log(picocolors_1.default.cyan(`  🔒 Compiling publisher-pinned runtime (TCI_TRUSTED_PUBKEY_HEX=${pinnedPubkeyHex.slice(0, 12)}..., TCI_REQUIRE_PINNED_V3=1)...`));
        }
        await (0, exec_1.runProcess)('cargo', ['build', ...(isRelease ? ['--release'] : []), '--features', 'tauri/custom-protocol'], {
            cwd: installerTauriDir,
            env: pinnedPubkeyHex
                ? {
                    TCI_TRUSTED_PUBKEY_HEX: pinnedPubkeyHex,
                    TCI_REQUIRE_PINNED_V3: '1',
                    ...(pinnedPqPubkeySha256Hex
                        ? {
                            TCI_TRUSTED_PQ_PUBKEY_SHA256: pinnedPqPubkeySha256Hex,
                            TCI_REQUIRE_HYBRID: '1',
                        }
                        : {}),
                }
                : undefined,
        });
        let builtExe = null;
        if (exactBinName && node_fs_1.default.existsSync(node_path_1.default.join(binDir, exactBinName))) {
            builtExe = node_path_1.default.join(binDir, exactBinName);
        }
        else if (node_fs_1.default.existsSync(binDir)) {
            const files = node_fs_1.default.readdirSync(binDir);
            const found = files.find((f) => f.endsWith('.exe') &&
                !f.includes('uninstall') &&
                !f.startsWith('build-script') &&
                (f.includes('installer') ||
                    f.includes('runtime') ||
                    f.toLowerCase().includes(appConfig.appName.toLowerCase().replace(/[^a-z0-9]/g, ''))));
            if (found) {
                builtExe = node_path_1.default.join(binDir, found);
            }
        }
        if (builtExe) {
            if (pinnedPubkeyHex) {
                (0, sfx_1.verifyRuntimeBinaryPin)(builtExe, pinnedPubkeyHex, pinnedPqPubkeySha256Hex);
            }
            return builtExe;
        }
    }
    if (pinnedPubkeyHex) {
        throw new Error(`Ed25519 signing key is configured (${pinnedPubkeyHex.slice(0, 12)}...), and unpinned runtimes are prohibited. Provide installer/src-tauri to compile a pinned runtime or set TCI_RUNTIME_PATH to a runtime compiled with TCI_TRUSTED_PUBKEY_HEX=${pinnedPubkeyHex}.`);
    }
    throw new Error(`Could not locate or build installer runtime executable. Set TCI_RUNTIME_PATH or ensure Rust/Cargo is installed.`);
}
async function signExecutableIfConfigured(cwd, exePath, appConfig) {
    if (appConfig.signCommand) {
        const tokens = (0, exec_1.splitCommandLine)(appConfig.signCommand);
        if (tokens.length > 0) {
            const hasPlaceholder = tokens.some((t) => t.includes('%1'));
            const finalTokens = hasPlaceholder
                ? tokens.map((t) => t.replace(/%1/g, exePath))
                : [...tokens, exePath];
            await (0, exec_1.runProcess)(finalTokens[0], finalTokens.slice(1));
            return 'Signed (custom signCommand)';
        }
    }
    const signTool = (0, cert_1.findSignToolExecutable)() || 'signtool';
    if (appConfig.signPfxPath) {
        const resolvedPfx = node_path_1.default.resolve(cwd, appConfig.signPfxPath);
        if (!node_fs_1.default.existsSync(resolvedPfx)) {
            throw new Error(`Authenticode signing failed: PFX file not found: ${resolvedPfx}`);
        }
        const args = ['sign', '/f', resolvedPfx];
        if (appConfig.signPasswordEnv) {
            const password = process.env[appConfig.signPasswordEnv];
            if (!password) {
                throw new Error(`Authenticode signing failed: PFX password environment variable '${appConfig.signPasswordEnv}' is not set.`);
            }
            console.warn(picocolors_1.default.yellow('  ⚠ Security Notice: Passing PFX password via signtool `/p` exposes it transiently in local process argv. Prefer `sign.certificateThumbprint` (Windows Certificate Store) or `sign.command` (HSM/KMS/Trusted Signing) in shared CI environments.'));
            args.push('/p', password);
        }
        args.push('/fd', 'SHA256', ...(appConfig.timestampUrl
            ? ['/tr', appConfig.timestampUrl, '/td', 'SHA256']
            : []), exePath);
        await (0, exec_1.runProcess)(signTool, args);
        return `Signed (PFX ${node_path_1.default.basename(resolvedPfx)})`;
    }
    if (appConfig.certificateThumbprint) {
        const args = [
            'sign',
            '/sha1',
            appConfig.certificateThumbprint,
            '/fd',
            'SHA256',
            ...(appConfig.timestampUrl
                ? ['/tr', appConfig.timestampUrl, '/td', 'SHA256']
                : []),
            exePath,
        ];
        await (0, exec_1.runProcess)(signTool, args);
        return `Signed (thumbprint ${appConfig.certificateThumbprint.slice(0, 8)}...)`;
    }
    return 'Unsigned';
}
