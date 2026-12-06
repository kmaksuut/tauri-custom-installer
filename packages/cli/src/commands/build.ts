import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import { createPayloadArchiveDetailed, createZipArchive } from '../utils/archiver';
import { type AppConfig, detectAppConfig, detectPackageManager } from '../utils/config';
import { resolveTauriCliCommand, runProcess, splitCommandLine, tryExecOutput } from '../utils/exec';
import { obfuscateUiBundleDirectory } from '../utils/obfuscator';
import { buildSfxExecutable, extractRawEd25519PublicKey } from '../utils/sfx';
import { findSignToolExecutable, parseCertificateFile } from './cert';
import { getCliRootDir } from './init';

export interface BuildOptions {
  release?: boolean;
  debug?: boolean;
  skipAppBuild?: boolean;
  arch?: string;
  sign?: boolean;
  allowUnpinned?: boolean;
  dryRun?: boolean;
}

export interface ResolvedSigningKey {
  signingPrivateKeyPem?: string;
  derivedPubkeyHex?: string;
}

export function resolveAndValidateSigningKey(
  cwd: string,
  appConfig: Pick<
    AppConfig,
    'ed25519PrivateKeyEnv' | 'ed25519PrivateKeyPath' | 'ed25519PublicKeyHex'
  >
): ResolvedSigningKey {
  let signingPrivateKeyPem: string | undefined;
  const envKeyName = appConfig.ed25519PrivateKeyEnv || 'TCI_SIGNING_PRIVATE_KEY';
  if (process.env[envKeyName]?.trim()) {
    signingPrivateKeyPem = process.env[envKeyName]!.trim();
  } else if (appConfig.ed25519PrivateKeyPath) {
    const resolvedKeyPath = path.resolve(cwd, appConfig.ed25519PrivateKeyPath);
    if (!fs.existsSync(resolvedKeyPath)) {
      throw new Error(`Ed25519 signing private key file not found: ${resolvedKeyPath}`);
    }
    signingPrivateKeyPem = fs.readFileSync(resolvedKeyPath, 'utf8');
  }

  const configuredPubkey = appConfig.ed25519PublicKeyHex?.trim().toLowerCase();
  if (!signingPrivateKeyPem) {
    if (configuredPubkey) {
      throw new Error(
        `ed25519PublicKeyHex is configured (${configuredPubkey}), but no Ed25519 private signing key (${envKeyName} or sign.ed25519PrivateKeyPath) was provided.`
      );
    }
    return {};
  }

  const derivedPubkeyHex = extractRawEd25519PublicKey(signingPrivateKeyPem)
    .toString('hex')
    .toLowerCase();

  if (configuredPubkey && configuredPubkey !== derivedPubkeyHex) {
    throw new Error(
      `Ed25519 public key mismatch: configured ed25519PublicKeyHex (${configuredPubkey}) does not match key derived from private signing key (${derivedPubkeyHex}).`
    );
  }

  return {
    signingPrivateKeyPem,
    derivedPubkeyHex,
  };
}

export async function resolveTauriUpdaterSignature(
  setupExePath: string,
  cwd: string
): Promise<string | undefined> {
  const sigPath = `${setupExePath}.sig`;
  if (fs.existsSync(sigPath)) {
    const existing = fs.readFileSync(sigPath, 'utf8').trim();
    if (existing.length > 0) {
      return existing;
    }
  }

  if (!process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) {
    return undefined;
  }

  const tauriCli = resolveTauriCliCommand([cwd]);
  try {
    if (tauriCli) {
      await runProcess(tauriCli.command, [...tauriCli.prefixArgs, 'signer', 'sign', setupExePath], {
        cwd,
      });
    }
  } catch {
    return undefined;
  }

  if (fs.existsSync(sigPath)) {
    const generated = fs.readFileSync(sigPath, 'utf8').trim();
    if (generated.length > 0) {
      return generated;
    }
  }
  return undefined;
}

interface StagedFileInfo {
  relPath: string;
  size: number;
}

interface StagedCertificateInfo {
  path: string;
  store: string;
  scope: string;
  sha256Thumbprint: string;
  removeOnUninstall: boolean;
  allowRootCa: boolean;
}

function resolveCargoTargetDir(cargoDir: string): string {
  const metaJson = tryExecOutput(
    'cargo',
    ['metadata', '--format-version', '1', '--no-deps'],
    cargoDir
  );
  if (metaJson) {
    try {
      const parsed = JSON.parse(metaJson);
      if (parsed.target_directory && fs.existsSync(parsed.target_directory)) {
        return parsed.target_directory;
      }
    } catch {
      // ignore
    }
  }
  return path.join(cargoDir, 'target');
}

function resolveHostTargetTriple(archOverride?: string): string {
  if (archOverride === 'arm64' || archOverride === 'aarch64-pc-windows-msvc') {
    return 'aarch64-pc-windows-msvc';
  }
  if (archOverride === 'x86' || archOverride === 'i686-pc-windows-msvc') {
    return 'i686-pc-windows-msvc';
  }
  if (archOverride === 'x64' || archOverride === 'x86_64-pc-windows-msvc') {
    return 'x86_64-pc-windows-msvc';
  }
  const rustcInfo = tryExecOutput('rustc', ['-vV']);
  if (rustcInfo) {
    const match = rustcInfo.match(/^host:\s*(\S+)/m);
    if (match?.[1]) return match[1];
  }
  return 'x86_64-pc-windows-msvc';
}

function stageApplicationPayload(
  cwd: string,
  appConfig: AppConfig,
  releaseDir: string | null,
  stageDir: string,
  targetTriple: string,
  isRelease = true
): {
  totalUncompressedBytes: number;
  stagedFiles: StagedFileInfo[];
  stagedCertificates: StagedCertificateInfo[];
} {
  if (fs.existsSync(stageDir)) {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
  fs.mkdirSync(stageDir, { recursive: true });

  const stagedFiles: StagedFileInfo[] = [];
  const stagedCertificates: StagedCertificateInfo[] = [];
  let totalUncompressedBytes = 0;
  let mainBinaryStaged = false;

  const copyIntoStage = (srcFile: string, relDest: string) => {
    if (!fs.existsSync(srcFile) || !fs.statSync(srcFile).isFile()) return false;
    const destPath = path.join(stageDir, relDest);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcFile, destPath);
    const size = fs.statSync(srcFile).size;
    totalUncompressedBytes += size;
    stagedFiles.push({ relPath: relDest.replace(/\\/g, '/'), size });
    return true;
  };

  if (releaseDir && fs.existsSync(releaseDir)) {
    // 1. Stage main application binary
    const expectedMainExe = path.join(releaseDir, appConfig.executableName);
    if (copyIntoStage(expectedMainExe, appConfig.executableName)) {
      mainBinaryStaged = true;
    } else {
      // Fallback: find the primary non-installer executable in releaseDir
      const entries = fs.readdirSync(releaseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (
          entry.isFile() &&
          entry.name.toLowerCase().endsWith('.exe') &&
          !entry.name.includes('-installer') &&
          !entry.name.includes('tci-runtime') &&
          !entry.name.includes('uninstall') &&
          !entry.name.startsWith('build-script')
        ) {
          if (copyIntoStage(path.join(releaseDir, entry.name), entry.name)) {
            appConfig.executableName = entry.name;
            mainBinaryStaged = true;
            break;
          }
        }
      }
    }

    // 2. Stage runtime DLLs (e.g., WebView2Loader.dll, ffmpeg.dll) next to the main binary
    const entries = fs.readdirSync(releaseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.dll')) {
        copyIntoStage(path.join(releaseDir, entry.name), entry.name);
      }
    }
  }

  // 3. Stage `bundle.externalBin` sidecars (stripping `-${targetTriple}` suffix per Tauri convention)
  const mainTauriDir = path.join(cwd, 'src-tauri');
  for (const extBin of appConfig.externalBin) {
    const cleanRel = extBin.replace(/\.exe$/i, '');
    const withTriple = path.resolve(mainTauriDir, `${cleanRel}-${targetTriple}.exe`);
    const plain = path.resolve(mainTauriDir, `${cleanRel}.exe`);
    const destName = `${path.basename(cleanRel)}.exe`;
    if (fs.existsSync(withTriple)) {
      copyIntoStage(withTriple, destName);
    } else if (fs.existsSync(plain)) {
      copyIntoStage(plain, destName);
    }
  }

  // 4. Stage `bundle.resources`
  if (Array.isArray(appConfig.resources)) {
    for (const resItem of appConfig.resources) {
      const srcPath = path.resolve(mainTauriDir, resItem);
      if (fs.existsSync(srcPath)) {
        if (fs.statSync(srcPath).isFile()) {
          copyIntoStage(srcPath, path.basename(srcPath));
        } else if (fs.statSync(srcPath).isDirectory()) {
          copyDirIntoStage(srcPath, path.basename(srcPath), copyIntoStage);
        }
      }
    }
  } else if (appConfig.resources && typeof appConfig.resources === 'object') {
    for (const [srcRel, destRel] of Object.entries(appConfig.resources)) {
      const srcPath = path.resolve(mainTauriDir, srcRel);
      if (fs.existsSync(srcPath)) {
        if (fs.statSync(srcPath).isFile()) {
          copyIntoStage(srcPath, destRel);
        } else if (fs.statSync(srcPath).isDirectory()) {
          copyDirIntoStage(srcPath, destRel, copyIntoStage);
        }
      }
    }
  }

  // 5. Validate and stage configured code-signing/trust certificates into `.tci/certs/`
  for (const [idx, cert] of (appConfig.certificates || []).entries()) {
    const srcCertPath = path.resolve(cwd, cert.path);
    if (!fs.existsSync(srcCertPath) || !fs.statSync(srcCertPath).isFile()) {
      throw new Error(`Configured certificate file not found: ${cert.path}`);
    }
    const parsedCert = parseCertificateFile(srcCertPath);
    const configuredThumbprint = cert.sha256Thumbprint
      ? cert.sha256Thumbprint.replace(/[\s:]/g, '').toLowerCase()
      : '';
    if (isRelease && !configuredThumbprint) {
      throw new Error(
        `Certificate ${cert.path} is missing required 'sha256Thumbprint' pin in tci.config.json. Run 'tci cert check ${cert.path}' to inspect its SHA-256 thumbprint.`
      );
    }
    if (configuredThumbprint && configuredThumbprint !== parsedCert.sha256Thumbprint) {
      throw new Error(
        `Certificate SHA-256 thumbprint mismatch for ${cert.path}: config=${configuredThumbprint}, actual=${parsedCert.sha256Thumbprint}`
      );
    }
    const relCertDest = `.tci/certs/${idx}-${path.basename(srcCertPath)}`;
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
    const stubExe = path.join(stageDir, appConfig.executableName);
    const stubContent = Buffer.alloc(64 * 1024, 'MZ_TAURI_APPLICATION_PAYLOAD_DEMO');
    fs.writeFileSync(stubExe, stubContent);
    totalUncompressedBytes += stubContent.length;
    stagedFiles.push({ relPath: appConfig.executableName, size: stubContent.length });
  }

  return { totalUncompressedBytes, stagedFiles, stagedCertificates };
}

function copyDirIntoStage(
  srcDir: string,
  destRelPrefix: string,
  copyIntoStage: (src: string, rel: string) => boolean
) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullSrc = path.join(srcDir, entry.name);
    const relTarget = path.join(destRelPrefix, entry.name);
    if (entry.isDirectory()) {
      copyDirIntoStage(fullSrc, relTarget, copyIntoStage);
    } else if (entry.isFile()) {
      copyIntoStage(fullSrc, relTarget);
    }
  }
}

export function syncAppIconsToInstaller(cwd: string, installerDir: string): boolean {
  const userIconsDir = path.join(cwd, 'src-tauri', 'icons');
  const installerIconsDir = path.join(installerDir, 'src-tauri', 'icons');
  if (!fs.existsSync(userIconsDir) || !fs.existsSync(installerIconsDir)) {
    return false;
  }
  let copied = false;
  for (const iconFile of ['icon.ico', '32x32.png', '128x128.png', '128x128@2x.png']) {
    const srcIcon = path.join(userIconsDir, iconFile);
    if (fs.existsSync(srcIcon)) {
      try {
        fs.copyFileSync(srcIcon, path.join(installerIconsDir, iconFile));
        copied = true;
      } catch {
        // ignore copy errors
      }
    }
  }
  return copied;
}

export async function runBuild(options: BuildOptions): Promise<void> {
  const startTime = Date.now();
  const cwd = process.cwd();
  const appConfig = detectAppConfig(cwd);
  const installerDir = path.resolve(cwd, appConfig.uiRoot || './installer');

  if (!fs.existsSync(installerDir)) {
    console.error(pc.red(`❌ No '${appConfig.uiRoot}' directory found in ${cwd}`));
    console.error(pc.yellow(`Run '${pc.bold('tauri-custom-installer init')}' first.`));
    process.exit(1);
  }

  // Automatically propagate updated application icons to installer/src-tauri/icons if present
  syncAppIconsToInstaller(cwd, installerDir);

  const isRelease = options.debug ? false : options.release !== false;
  const profileDirName = isRelease ? 'release' : 'debug';
  const targetTriple = resolveHostTargetTriple(options.arch);
  const archLabel = targetTriple.startsWith('aarch64')
    ? 'arm64'
    : targetTriple.startsWith('i686')
      ? 'x86'
      : 'x64';
  const pm = detectPackageManager(cwd);

  console.log(
    pc.cyan(
      `\n📦 Building Custom Installer for ${pc.bold(appConfig.appName)} (v${appConfig.version}, ${archLabel}, ${profileDirName})`
    )
  );

  // Step 1: Build the main application if not skipped
  const mainTauriDir = path.join(cwd, 'src-tauri');
  if (!options.skipAppBuild && !options.dryRun && fs.existsSync(mainTauriDir)) {
    console.log(pc.blue(`\n[1/4] Compiling main application (${profileDirName})...`));
    await buildMainTauriApp(cwd, mainTauriDir, pm, isRelease);
  } else {
    console.log(
      pc.gray(
        `\n[1/4] Skipping main app compilation (${options.dryRun ? '--dry-run' : '--skip-app-build'})`
      )
    );
  }

  // Step 2: Locate compiled binary files & stage payload
  console.log(pc.blue(`\n[2/4] Staging & compressing application payload...`));
  let releaseDir: string | null = null;
  if (fs.existsSync(mainTauriDir)) {
    const cargoTarget = resolveCargoTargetDir(mainTauriDir);
    const candidates = [
      path.join(cargoTarget, targetTriple, profileDirName),
      path.join(cargoTarget, profileDirName),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        releaseDir = c;
        break;
      }
    }
  }

  const stageDir = path.join(installerDir, '.payload_staging');
  const { totalUncompressedBytes, stagedFiles, stagedCertificates } = stageApplicationPayload(
    cwd,
    appConfig,
    releaseDir,
    stageDir,
    targetTriple,
    isRelease
  );

  if (options.dryRun) {
    console.log(pc.cyan(`\n📋 Dry-Run Payload File Manifest (${stagedFiles.length} files):`));
    for (const f of stagedFiles) {
      console.log(`  - ${pc.bold(f.relPath)} (${(f.size / 1024).toFixed(1)} KB)`);
    }
    console.log(
      pc.green(
        `\nTotal Uncompressed Payload: ${(totalUncompressedBytes / (1024 * 1024)).toFixed(2)} MB\n`
      )
    );
    fs.rmSync(stageDir, { recursive: true, force: true });
    return;
  }

  // Sync updated metadata and requiredBytes to installer/src/installer.config.json
  const installerConfigPath = path.join(installerDir, 'src', 'installer.config.json');
  if (fs.existsSync(path.dirname(installerConfigPath))) {
    const configData = {
      appName: appConfig.appName,
      appId: appConfig.identifier,
      appVersion: appConfig.version,
      publisher: appConfig.publisher,
      executableName: appConfig.executableName,
      requiredBytes: Math.max(totalUncompressedBytes, 15 * 1024 * 1024),
    };
    fs.writeFileSync(installerConfigPath, JSON.stringify(configData, null, 2));
  }

  const preferZstd = appConfig.compression !== 'zip';
  const payloadDir = path.join(installerDir, '.tci');
  fs.mkdirSync(payloadDir, { recursive: true });
  const payloadArchivePath = path.join(
    payloadDir,
    preferZstd ? 'app_payload.tar.zst' : 'app_payload.zip'
  );

  const archiveResult = await createPayloadArchiveDetailed(
    stageDir,
    payloadArchivePath,
    preferZstd
  );
  console.log(
    pc.green(
      `✔ Payload archived (${archiveResult.format}): ${(archiveResult.compressedBytes / 1024).toFixed(1)} KB (${archiveResult.fileCount} files)`
    )
  );

  // Step 3: Build installer frontend UI & pack ui.zip
  console.log(pc.blue(`\n[3/4] Building installer frontend UI...`));
  const installerPm = detectPackageManager(installerDir);
  if (!fs.existsSync(path.join(installerDir, 'node_modules'))) {
    throw new Error(
      `Missing installer dependencies (${path.join(installerDir, 'node_modules')}). Run 'cd ${appConfig.uiRoot || './installer'} && ${installerPm} install' first.`
    );
  }
  await runProcess(installerPm, ['run', 'build'], { cwd: installerDir });

  const uiDistDir = path.resolve(cwd, appConfig.uiOutDir || path.join(installerDir, 'dist'));
  const shouldArmorAndObfuscate = isRelease && appConfig.obfuscate !== false;
  if (shouldArmorAndObfuscate && fs.existsSync(uiDistDir)) {
    const obf = obfuscateUiBundleDirectory(uiDistDir);
    console.log(
      pc.green(
        `✔ Release UI obfuscated (${obf.filesProcessed} files, ${obf.stringsEncoded} strings encoded, ${obf.sourcemapsRemoved} source maps stripped)`
      )
    );
  }
  // Expose the app logo to the installer/uninstaller UI as `/app-icon.png`
  const logoPng = resolveSetupLogoPng(cwd, installerDir);
  if (logoPng && fs.existsSync(uiDistDir)) {
    fs.copyFileSync(logoPng, path.join(uiDistDir, 'app-icon.png'));
  }
  const uiZipPath = path.join(payloadDir, 'ui.zip');
  let uiZipBytes = 0;
  if (fs.existsSync(uiDistDir)) {
    uiZipBytes = await createZipArchive(uiDistDir, uiZipPath);
  }

  const { signingPrivateKeyPem, derivedPubkeyHex } = resolveAndValidateSigningKey(
    cwd,
    appConfig
  );

  // Step 4: Resolve or compile runtime stub and assemble single-file SFX executable
  console.log(pc.blue(`\n[4/4] Assembling standalone setup executable...`));
  if (isRelease && !derivedPubkeyHex) {
    console.log(
      pc.yellow(
        '  ⚠ Release build has no Ed25519 publisher signing key configured; runtime will not be publisher-pinned. Run `tci cert keygen` and set TCI_SIGNING_PRIVATE_KEY for SFX V3 verification.'
      )
    );
  }
  const runtimeExePath = await resolveOrBuildRuntimeExecutable(
    cwd,
    installerDir,
    appConfig,
    isRelease,
    derivedPubkeyHex,
    options.allowUnpinned
  );

  const outputDist = path.resolve(cwd, appConfig.outputDir || './dist');
  fs.mkdirSync(outputDist, { recursive: true });

  const setupExeName = `${appConfig.appName.replace(/\s+/g, '-')}-Setup-${appConfig.version}-${archLabel}.exe`;
  const finalSetupPath = path.join(outputDist, setupExeName);

  // Also write backward-compatible name `<App>-Setup-v<version>.exe`
  const compatSetupName = `${appConfig.appName.replace(/\s+/g, '-')}-Setup-v${appConfig.version}.exe`;
  const compatSetupPath = path.join(outputDist, compatSetupName);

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

  const sfxResult = buildSfxExecutable({
    runtimeExePath,
    iconPath: resolveSetupIconPath(cwd, installerDir),
    uiZipPath: uiZipBytes > 0 ? uiZipPath : null,
    payloadPath: payloadArchivePath,
    manifest: embeddedManifest,
    outputExePath: finalSetupPath,
    armor: shouldArmorAndObfuscate,
    signingPrivateKeyPem,
  });

  if (compatSetupPath !== finalSetupPath) {
    fs.copyFileSync(finalSetupPath, compatSetupPath);
  }

  // Optional Code Signing
  let signStatus = 'Unsigned (no signCommand, PFX, or thumbprint configured)';
  if (
    options.sign !== false &&
    (appConfig.signCommand || appConfig.certificateThumbprint || appConfig.signPfxPath)
  ) {
    signStatus = await signExecutableIfConfigured(cwd, finalSetupPath, appConfig);
    if (compatSetupPath !== finalSetupPath) {
      fs.copyFileSync(finalSetupPath, compatSetupPath);
    }
  }

  // Optional Updater Artifact (`latest.json`)
  if (appConfig.createUpdaterArtifacts) {
    const minisignSignature = await resolveTauriUpdaterSignature(finalSetupPath, cwd);
    if (!minisignSignature) {
      console.log(
        pc.yellow(
          '  ⚠ Updater latest.json: no Tauri minisign .sig found (set TAURI_SIGNING_PRIVATE_KEY or sign with `tauri signer sign`); omitting `signature` rather than writing raw SHA-256.'
        )
      );
    }
    const platformKey = `windows-${archLabel === 'arm64' ? 'aarch64' : archLabel === 'x86' ? 'i686' : 'x86_64'}`;
    const latestJson = {
      version: appConfig.version,
      notes: `${appConfig.appName} v${appConfig.version}`,
      pub_date: new Date().toISOString(),
      platforms: {
        [platformKey]: {
          ...(minisignSignature ? { signature: minisignSignature } : {}),
          sha256: sfxResult.setupSha256Hex,
          url: setupExeName,
        },
      },
    };
    fs.writeFileSync(
      path.join(outputDist, 'latest.json'),
      JSON.stringify(latestJson, null, 2)
    );
  }

  // Clean temporary staging
  if (fs.existsSync(stageDir)) {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
  if (fs.existsSync(payloadDir)) {
    fs.rmSync(payloadDir, { recursive: true, force: true });
  }

  const ratio =
    archiveResult.uncompressedBytes > 0
      ? ((archiveResult.compressedBytes / archiveResult.uncompressedBytes) * 100).toFixed(1)
      : '100.0';
  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);

  console.log(pc.green(`\n🎉 Custom Installer build complete in ${elapsedSec}s!`));
  console.log(pc.cyan(`┌──────────────────────────────────────────────────────────────`));
  console.log(
    `${pc.cyan('│')} ${pc.bold('Output File:')}      ${pc.cyan(finalSetupPath)}`
  );
  console.log(
    `${pc.cyan('│')} ${pc.bold('Payload Size:')}     ${(archiveResult.uncompressedBytes / 1024).toFixed(1)} KB → ${(archiveResult.compressedBytes / 1024).toFixed(1)} KB (${ratio}%, ${archiveResult.format})`
  );
  console.log(
    `${pc.cyan('│')} ${pc.bold('UI Bundle Size:')}   ${(sfxResult.uiBytes / 1024).toFixed(1)} KB`
  );
  console.log(
    `${pc.cyan('│')} ${pc.bold('SFX Protection:')}   ${
      sfxResult.isV3Signed
        ? 'V3 Ed25519 Signed + V3 CTR Armor + UI Obfuscation'
        : sfxResult.isV2Armored
          ? 'V2 SHA-256 CTR + UI Obfuscation'
          : 'V1 Plaintext'
    }`
  );
  if (stagedCertificates.length > 0) {
    console.log(
      `${pc.cyan('│')} ${pc.bold('Certificates:')}     ${stagedCertificates.length} thumbprint-pinned`
    );
  }
  console.log(
    `${pc.cyan('│')} ${pc.bold('Setup .exe Size:')}  ${(sfxResult.totalExeBytes / (1024 * 1024)).toFixed(2)} MB`
  );
  console.log(`${pc.cyan('│')} ${pc.bold('Code Signing:')}     ${signStatus}`);
  console.log(`${pc.cyan('│')} ${pc.bold('SHA-256:')}          ${sfxResult.setupSha256Hex}`);
  console.log(pc.cyan(`└──────────────────────────────────────────────────────────────\n`));
}

async function buildMainTauriApp(
  cwd: string,
  mainTauriDir: string,
  _pm: string,
  isRelease: boolean
): Promise<void> {
  const tauriCli = resolveTauriCliCommand([cwd]);
  const buildArgs = ['build', '--no-bundle', ...(isRelease ? [] : ['--debug'])];

  if (tauriCli) {
    await runProcess(tauriCli.command, [...tauriCli.prefixArgs, ...buildArgs], { cwd });
    return;
  }

  // Fallback when neither @tauri-apps/cli nor cargo-tauri is installed:
  // Run `beforeBuildCommand` from tauri.conf.json first so frontend assets exist, then compile with cargo
  const tauriConfPath = path.join(mainTauriDir, 'tauri.conf.json');
  if (fs.existsSync(tauriConfPath)) {
    try {
      const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
      const beforeBuild = conf.build?.beforeBuildCommand;
      if (typeof beforeBuild === 'string' && beforeBuild.trim().length > 0) {
        const parts = splitCommandLine(beforeBuild.trim());
        if (parts.length > 0) {
          await runProcess(parts[0], parts.slice(1), { cwd });
        }
      }
    } catch {
      // ignore
    }
  }

  const cargoArgs = [
    'build',
    ...(isRelease ? ['--release'] : []),
    '--features',
    'tauri/custom-protocol',
  ];
  await runProcess('cargo', cargoArgs, { cwd: mainTauriDir });
}

function resolveSetupIconPath(cwd: string, installerDir: string): string | null {
  for (const dir of [
    path.join(cwd, 'src-tauri', 'icons'),
    path.join(installerDir, 'src-tauri', 'icons'),
  ]) {
    const ico = path.join(dir, 'icon.ico');
    if (fs.existsSync(ico) && fs.statSync(ico).size > 200) return ico;
  }
  return null;
}

function resolveSetupLogoPng(cwd: string, installerDir: string): string | null {
  for (const dir of [
    path.join(cwd, 'src-tauri', 'icons'),
    path.join(installerDir, 'src-tauri', 'icons'),
  ]) {
    for (const name of ['128x128@2x.png', '128x128.png', 'icon.png']) {
      const f = path.join(dir, name);
      if (fs.existsSync(f) && fs.statSync(f).size > 200) return f;
    }
  }
  return null;
}

async function resolveOrBuildRuntimeExecutable(
  _cwd: string,
  installerDir: string,
  appConfig: AppConfig,
  isRelease: boolean,
  pinnedPubkeyHex?: string,
  allowUnpinned?: boolean
): Promise<string> {
  const profileDirName = isRelease ? 'release' : 'debug';

  // 1. Explicit TCI_RUNTIME_PATH environment variable
  if (process.env.TCI_RUNTIME_PATH && fs.existsSync(process.env.TCI_RUNTIME_PATH)) {
    return process.env.TCI_RUNTIME_PATH;
  }

  const vendorRuntime = path.join(getCliRootDir(), 'vendor', 'runtime', 'tci-runtime.exe');

  // 2. When no publisher key pinning is configured, reuse packaged prebuilt runtime if present
  if (!pinnedPubkeyHex && fs.existsSync(vendorRuntime)) {
    return vendorRuntime;
  }

  // 3. If installer/src-tauri exists, build (or recompile with pinned key) its runtime binary
  const installerTauriDir = path.join(installerDir, 'src-tauri');
  if (fs.existsSync(installerTauriDir)) {
    // Ensure placeholder payload exists for legacy build.rs if present
    const legacyPayloadDir = path.join(installerTauriDir, 'payload');
    fs.mkdirSync(legacyPayloadDir, { recursive: true });
    const legacyZip = path.join(legacyPayloadDir, 'app_payload.zip');
    if (!fs.existsSync(legacyZip)) {
      const emptyZip = Buffer.from([
        0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]);
      fs.writeFileSync(legacyZip, emptyZip);
    }

    const cargoToml = fs.readFileSync(path.join(installerTauriDir, 'Cargo.toml'), 'utf8');
    const pkgMatch = cargoToml.match(/^\s*name\s*=\s*"([^"]+)"/m);
    const exactBinName = pkgMatch?.[1] ? `${pkgMatch[1]}.exe` : null;

    const targetDir = resolveCargoTargetDir(installerTauriDir);
    const binDir = path.join(targetDir, profileDirName);

    if (!pinnedPubkeyHex) {
      const prebuiltRuntime = path.join(binDir, 'tci-runtime.exe');
      if (fs.existsSync(prebuiltRuntime)) {
        return prebuiltRuntime;
      }
    } else {
      console.log(
        pc.cyan(
          `  🔒 Compiling publisher-pinned runtime (TCI_TRUSTED_PUBKEY_HEX=${pinnedPubkeyHex.slice(0, 12)}..., TCI_REQUIRE_PINNED_V3=1)...`
        )
      );
    }

    await runProcess(
      'cargo',
      ['build', ...(isRelease ? ['--release'] : []), '--features', 'tauri/custom-protocol'],
      {
        cwd: installerTauriDir,
        env: pinnedPubkeyHex
          ? {
              TCI_TRUSTED_PUBKEY_HEX: pinnedPubkeyHex,
              TCI_REQUIRE_PINNED_V3: '1',
            }
          : undefined,
      }
    );

    if (exactBinName && fs.existsSync(path.join(binDir, exactBinName))) {
      return path.join(binDir, exactBinName);
    }

    if (fs.existsSync(binDir)) {
      const files = fs.readdirSync(binDir);
      const found = files.find(
        (f) =>
          f.endsWith('.exe') &&
          !f.includes('uninstall') &&
          !f.startsWith('build-script') &&
          (f.includes('installer') ||
            f.includes('runtime') ||
            f.toLowerCase().includes(appConfig.appName.toLowerCase().replace(/[^a-z0-9]/g, '')))
      );
      if (found) {
        return path.join(binDir, found);
      }
    }
  }

  if (pinnedPubkeyHex && fs.existsSync(vendorRuntime)) {
    if (allowUnpinned) {
      console.log(
        pc.yellow(
          '  ⚠ --allow-unpinned enabled: falling back to unpinned prebuilt tci-runtime.exe (publisher identity is NOT compile-time pinned!).'
        )
      );
      return vendorRuntime;
    }
    throw new Error(
      `Ed25519 signing key is configured (${pinnedPubkeyHex.slice(0, 12)}...), but no installer/src-tauri crate was found to compile a publisher-pinned runtime. Either provide installer/src-tauri, set TCI_RUNTIME_PATH to a runtime compiled with TCI_TRUSTED_PUBKEY_HEX=${pinnedPubkeyHex}, or pass --allow-unpinned.`
    );
  }

  throw new Error(
    `Could not locate or build installer runtime executable. Set TCI_RUNTIME_PATH or ensure Rust/Cargo is installed.`
  );
}

async function signExecutableIfConfigured(
  cwd: string,
  exePath: string,
  appConfig: AppConfig
): Promise<string> {
  try {
    if (appConfig.signCommand) {
      const tokens = splitCommandLine(appConfig.signCommand);
      if (tokens.length > 0) {
        const hasPlaceholder = tokens.some((t) => t.includes('%1'));
        const finalTokens = hasPlaceholder
          ? tokens.map((t) => t.replace(/%1/g, exePath))
          : [...tokens, exePath];
        await runProcess(finalTokens[0], finalTokens.slice(1));
        return 'Signed (custom signCommand)';
      }
    }
    const signTool = findSignToolExecutable() || 'signtool';
    if (appConfig.signPfxPath) {
      const resolvedPfx = path.resolve(cwd, appConfig.signPfxPath);
      if (!fs.existsSync(resolvedPfx)) {
        return `Signing failed (PFX file not found: ${resolvedPfx})`;
      }
      const args = ['sign', '/f', resolvedPfx];
      if (appConfig.signPasswordEnv) {
        const password = process.env[appConfig.signPasswordEnv];
        if (!password) {
          return 'Signing failed (Configured PFX password environment variable is not set)';
        }
        args.push('/p', password);
      }
      args.push(
        '/fd',
        'SHA256',
        ...(appConfig.timestampUrl
          ? ['/tr', appConfig.timestampUrl, '/td', 'SHA256']
          : []),
        exePath
      );
      await runProcess(signTool, args);
      return `Signed (PFX ${path.basename(resolvedPfx)})`;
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
      await runProcess(signTool, args);
      return `Signed (thumbprint ${appConfig.certificateThumbprint.slice(0, 8)}...)`;
    }
  } catch (err: unknown) {
    return `Signing failed (${err instanceof Error ? err.message : String(err)})`;
  }
  return 'Unsigned';
}
