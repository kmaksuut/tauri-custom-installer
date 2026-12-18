import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'bun:test';
import {
  generateDevCertificate,
  parseCertificateFile,
  provisionSigningKeys,
} from '../src/commands/cert';
import {
  resolveAndValidateSigningKey,
  resolveOrBuildRuntimeExecutable,
  resolveTauriUpdaterSignature,
  signExecutableIfConfigured,
  syncAppIconsToInstaller,
  validatePrivateKeyFileHygiene,
} from '../src/commands/build';
import { runClean } from '../src/commands/clean';
import { runWinget } from '../src/commands/winget';
import {
  detectAppConfig,
  ensureCargoCustomProtocolFeature,
  ensureViteDevWatchIgnored,
  resolveProjectRoot,
} from '../src/utils/config';
import {
  escapeCmdBatchArg,
  resolveTauriCliCommand,
  splitCommandLine,
} from '../src/utils/exec';
import { createPayloadArchiveDetailed, createZipArchive } from '../src/utils/archiver';
import { obfuscateUiBundleDirectory } from '../src/utils/obfuscator';
import {
  buildRuntimePinRecord,
  buildSfxExecutable,
  deriveMlDsa65FromSeedHex,
  generateEd25519Keypair,
  generateHybridKeypair,
  inspectRuntimePinnedPubkey,
  inspectSfxExecutable,
  verifyRuntimeBinaryPin,
} from '../src/utils/sfx';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('TCI CLI Security, Armor, Signing & Hygiene', () => {
  it('splits shell-style command lines with single and double quotes safely', () => {
    const parsed = splitCommandLine(
      `"C:\\Program Files (x86)\\Windows Kits\\signtool.exe" sign /f 'C:\\My Certs\\dev.pfx' "%1"`
    );
    expect(parsed).toEqual([
      'C:\\Program Files (x86)\\Windows Kits\\signtool.exe',
      'sign',
      '/f',
      'C:\\My Certs\\dev.pfx',
      '%1',
    ]);
    expect(splitCommandLine('   ')).toEqual([]);
  });

  it('obfuscates UI JS strings, strips sourcemaps, injects HTML guard, and preserves valid ESM execution', async () => {
    const uiDir = makeTempDir('tci-cli-obf-');
    const jsPath = path.join(uiDir, 'bundle.js');
    const mapPath = path.join(uiDir, 'bundle.js.map');
    const htmlPath = path.join(uiDir, 'index.html');

    fs.writeFileSync(
      jsPath,
      `// Secret dev comment\nexport function getGreeting() {\n  const label = "SuperSecretInstallerTitle";\n  return label + " OK";\n}\n`,
      'utf8'
    );
    fs.writeFileSync(mapPath, '{"version":3}', 'utf8');
    fs.writeFileSync(
      htmlPath,
      '<!doctype html><html><head><title>App</title></head><body><!-- secret --><!<!-- nested -->--></body></html>',
      'utf8'
    );

    const res = obfuscateUiBundleDirectory(uiDir, { seedHex: '00112233445566778899aabbccddeeff' });
    expect(res.sourcemapsRemoved).toBe(1);
    expect(res.filesProcessed).toBe(2);
    expect(res.stringsEncoded).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(mapPath)).toBe(false);

    const obfJs = fs.readFileSync(jsPath, 'utf8');
    expect(obfJs).not.toContain('SuperSecretInstallerTitle');
    expect(obfJs).not.toContain('Secret dev comment');

    const obfHtml = fs.readFileSync(htmlPath, 'utf8');
    expect(obfHtml).toContain('data-tci-guard="1"');
    expect(obfHtml).toContain('src="./tci-guard.js"');
    expect(obfHtml).not.toContain('<script data-tci-guard="1">(');
    expect(obfHtml).not.toContain('<!-- secret -->');
    expect(obfHtml).not.toContain('<!--');
    expect(fs.existsSync(path.join(uiDir, 'tci-guard.js'))).toBe(true);

    const loaded = await import(pathToFileURL(jsPath).href);
    expect(loaded.getGreeting()).toBe('SuperSecretInstallerTitle OK');
  });

  it('builds V2 SHA-256 CTR armored SFX executables (when explicitly allowed) and rejects unsigned builds by default', () => {
    const workDir = makeTempDir('tci-cli-sfx-');
    const runtimePath = path.join(workDir, 'tci-runtime.exe');
    const uiZipPath = path.join(workDir, 'ui.zip');
    const payloadPath = path.join(workDir, 'payload.tar.zst');
    const outExePath = path.join(workDir, 'MyApp-Setup.exe');

    fs.writeFileSync(runtimePath, Buffer.from('MZ_RUNTIME_STUB_BYTES_0123456789'));
    fs.writeFileSync(uiZipPath, Buffer.from('PK_FAKE_UI_ARCHIVE_PLAINTEXT_MARKER_XYZ'));
    fs.writeFileSync(payloadPath, Buffer.from('ZSTD_FAKE_PAYLOAD_DATA'));

    // Default trust policy rejects unsigned V1/V2 builds
    expect(() =>
      buildSfxExecutable({
        runtimeExePath: runtimePath,
        uiZipPath,
        payloadPath,
        manifest: { appName: 'ConfidentialAppName', version: '0.2.0' },
        outputExePath: outExePath,
        armor: true,
      })
    ).toThrow(/unsigned SFX V1\/V2/i);

    const buildRes = buildSfxExecutable({
      runtimeExePath: runtimePath,
      uiZipPath,
      payloadPath,
      manifest: { appName: 'ConfidentialAppName', version: '0.2.0' },
      outputExePath: outExePath,
      armor: true,
      allowUnsignedLegacy: true,
    });

    expect(buildRes.isV2Armored).toBe(true);

    const rawExe = fs.readFileSync(outExePath);
    expect(rawExe.includes(Buffer.from('ConfidentialAppName'))).toBe(false);
    expect(rawExe.includes(Buffer.from('PLAINTEXT_MARKER_XYZ'))).toBe(false);

    const inspectedUnsigned = inspectSfxExecutable(outExePath);
    expect(inspectedUnsigned.hasFooter).toBe(true);
    expect(inspectedUnsigned.isV2Armored).toBe(true);
    expect(inspectedUnsigned.hasAuthenticodeTrailer).toBe(false);

    // Append simulated Authenticode signature trailer
    fs.appendFileSync(outExePath, Buffer.alloc(1024, 0xaa));
    const inspectedSigned = inspectSfxExecutable(outExePath);
    expect(inspectedSigned.hasFooter).toBe(true);
    expect(inspectedSigned.isV2Armored).toBe(true);
    expect(inspectedSigned.hasAuthenticodeTrailer).toBe(true);
  });

  it('generates and parses valid ASN.1 DER development certificates', () => {
    const certDir = makeTempDir('tci-cli-cert-');
    const generated = generateDevCertificate(certDir, 'TCI Test Cert');
    expect(fs.existsSync(generated.cerPath)).toBe(true);
    expect(fs.existsSync(generated.keyPath)).toBe(true);
    expect(generated.sha256Thumbprint).toMatch(/^[0-9a-f]{64}$/);

    const parsed = parseCertificateFile(generated.cerPath);
    expect(parsed.format).toBe('DER');
    expect(parsed.sha256Thumbprint).toBe(generated.sha256Thumbprint);
  });

  it('cleans temporary staging and payload directories with runClean', () => {
    const workspaceDir = makeTempDir('tci-cli-clean-');
    const stagingDir = path.join(workspaceDir, 'installer', '.payload_staging');
    const payloadDir = path.join(workspaceDir, 'installer', 'src-tauri', 'payload');
    const tciCache = path.join(workspaceDir, '.tci');
    const keptSrc = path.join(workspaceDir, 'installer', 'src', 'App.tsx');

    fs.mkdirSync(stagingDir, { recursive: true });
    fs.mkdirSync(payloadDir, { recursive: true });
    fs.mkdirSync(tciCache, { recursive: true });
    fs.mkdirSync(path.dirname(keptSrc), { recursive: true });
    fs.writeFileSync(path.join(stagingDir, 'temp.bin'), '123');
    fs.writeFileSync(path.join(payloadDir, 'app_payload.zip'), '456');
    fs.writeFileSync(path.join(tciCache, 'state.json'), '{}');
    fs.writeFileSync(keptSrc, 'export const App = () => null;');

    const prevCwd = process.cwd();
    try {
      process.chdir(workspaceDir);
      runClean({ dryRun: false });
    } finally {
      process.chdir(prevCwd);
    }

    expect(fs.existsSync(stagingDir)).toBe(false);
    expect(fs.existsSync(payloadDir)).toBe(false);
    expect(fs.existsSync(tciCache)).toBe(false);
    expect(fs.existsSync(keptSrc)).toBe(true);
  });

  it('automatically synchronizes updated app icons from src-tauri/icons to installer/src-tauri/icons', () => {
    const workspaceDir = makeTempDir('tci-cli-icons-');
    const userIconsDir = path.join(workspaceDir, 'src-tauri', 'icons');
    const installerIconsDir = path.join(workspaceDir, 'installer', 'src-tauri', 'icons');

    fs.mkdirSync(userIconsDir, { recursive: true });
    fs.mkdirSync(installerIconsDir, { recursive: true });

    fs.writeFileSync(path.join(userIconsDir, 'icon.ico'), 'NEW_CUSTOM_APP_ICON_DATA');
    fs.writeFileSync(path.join(userIconsDir, '32x32.png'), 'PNG32');
    fs.writeFileSync(path.join(installerIconsDir, 'icon.ico'), 'OLD_TEMPLATE_ICON_DATA');

    const synced = syncAppIconsToInstaller(workspaceDir, path.join(workspaceDir, 'installer'));
    expect(synced).toBe(true);
    expect(fs.readFileSync(path.join(installerIconsDir, 'icon.ico'), 'utf8')).toBe(
      'NEW_CUSTOM_APP_ICON_DATA'
    );
    expect(fs.readFileSync(path.join(installerIconsDir, '32x32.png'), 'utf8')).toBe('PNG32');
  });

  it('builds and verifies SFX V3 Ed25519-signed executables and detects tampering', () => {
    const workDir = makeTempDir('tci-cli-v3-');
    const runtimePath = path.join(workDir, 'tci-runtime.exe');
    const uiZipPath = path.join(workDir, 'ui.zip');
    const payloadPath = path.join(workDir, 'payload.tar.zst');
    const outExePath = path.join(workDir, 'SignedSetup.exe');

    fs.writeFileSync(runtimePath, Buffer.from('MZ_RUNTIME_V3_STUB_BYTES'));
    fs.writeFileSync(uiZipPath, Buffer.from('PK_UI_V3_ARCHIVE'));
    fs.writeFileSync(payloadPath, Buffer.from('ZSTD_PAYLOAD_V3'));

    const kp = generateEd25519Keypair();
    const res = buildSfxExecutable({
      runtimeExePath: runtimePath,
      uiZipPath,
      payloadPath,
      manifest: { appName: 'SignedApp', version: '0.3.0' },
      outputExePath: outExePath,
      signingPrivateKeyPem: kp.privateKeyPem,
    });

    expect(res.formatVersion).toBe(3);
    expect(res.isV3Signed).toBe(true);
    expect(res.ed25519PubkeyHex).toBe(kp.publicKeyHex);

    const inspected = inspectSfxExecutable(outExePath);
    expect(inspected.hasFooter).toBe(true);
    expect(inspected.formatVersion).toBe(3);
    expect(inspected.isV3Signed).toBe(true);
    expect(inspected.signatureValid).toBe(true);
    expect(inspected.runtimeDigestValid).toBe(true);

    // Flip 1 byte in runtime stub -> signatureValid must become false
    const buf = fs.readFileSync(outExePath);
    buf[2] ^= 0xff;
    fs.writeFileSync(outExePath, buf);
    const tampered = inspectSfxExecutable(outExePath);
    expect(tampered.signatureValid).toBe(false);
    expect(tampered.runtimeDigestValid).toBe(false);
  });

  it('streams payload archives via createPayloadArchiveDetailed without OOM', async () => {
    const srcDir = makeTempDir('tci-cli-stream-src-');
    const outDir = makeTempDir('tci-cli-stream-out-');
    fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'app.exe'), Buffer.alloc(4096, 0x41));
    fs.writeFileSync(path.join(srcDir, 'sub', 'data.bin'), Buffer.alloc(8192, 0x42));

    const archiveOut = path.join(outDir, 'payload.tar.zst');
    const res = await createPayloadArchiveDetailed(srcDir, archiveOut, true);
    expect(res.fileCount).toBe(2);
    expect(res.uncompressedBytes).toBe(4096 + 8192);
    expect(fs.existsSync(archiveOut)).toBe(true);
    expect(res.compressedBytes).toBeGreaterThan(0);
  });

  it('escapes Windows batch metacharacters safely in escapeCmdBatchArg', () => {
    expect(escapeCmdBatchArg('plain')).toBe('plain');
    const escaped = escapeCmdBatchArg('C:\\App & (Test)\\run!%1^.exe');
    expect(escaped).toContain('^&');
    expect(escaped).toContain('^(');
    expect(escaped).toContain('^)');
    expect(escaped).toContain('^!');
    expect(escaped).toContain('^%');
  });

  it('derives and validates Ed25519 signing/pinning key pairs via resolveAndValidateSigningKey', () => {
    const dir = makeTempDir('tci-cli-key-pin-');
    const kp = generateEd25519Keypair();
    const keyPath = path.join(dir, 'ed25519.key.pem');
    fs.writeFileSync(keyPath, kp.privateKeyPem);

    const resolved = resolveAndValidateSigningKey(dir, {
      ed25519PrivateKeyPath: './ed25519.key.pem',
      ed25519PublicKeyHex: kp.publicKeyHex,
    });
    expect(resolved.derivedPubkeyHex).toBe(kp.publicKeyHex);
    expect(resolved.signingPrivateKeyPem).toContain('BEGIN PRIVATE KEY');

    expect(() =>
      resolveAndValidateSigningKey(dir, {
        ed25519PrivateKeyPath: './ed25519.key.pem',
        ed25519PublicKeyHex: '00'.repeat(32),
      })
    ).toThrow(/mismatch/i);

    expect(() =>
      resolveAndValidateSigningKey(dir, {
        ed25519PublicKeyHex: kp.publicKeyHex,
      })
    ).toThrow(/no Ed25519 private signing key/i);

    expect(() => resolveAndValidateSigningKey(dir, {}, { requireKey: true })).toThrow(
      /Release builds require an Ed25519/i
    );
  });

  it('verifies runtime binary publisher pin records and validates TCI_RUNTIME_PATH', async () => {
    const workDir = makeTempDir('tci-cli-rtpin-');
    const kp1 = generateEd25519Keypair();
    const kp2 = generateEd25519Keypair();

    const pinnedRuntime = path.join(workDir, 'pinned-runtime.exe');
    const wrongKeyRuntime = path.join(workDir, 'wrong-runtime.exe');
    const unpinnedRuntime = path.join(workDir, 'unpinned-runtime.exe');
    const missingMarkerRuntime = path.join(workDir, 'nomarker-runtime.exe');
    const conflictingRuntime = path.join(workDir, 'conflict-runtime.exe');

    fs.writeFileSync(
      pinnedRuntime,
      Buffer.concat([
        Buffer.from('MZ_RUNTIME_HEADER'),
        buildRuntimePinRecord(kp1.publicKeyHex, true),
        Buffer.from('MZ_RUNTIME_TAIL'),
      ])
    );
    fs.writeFileSync(
      wrongKeyRuntime,
      Buffer.concat([Buffer.from('MZ'), buildRuntimePinRecord(kp2.publicKeyHex, true)])
    );
    fs.writeFileSync(
      unpinnedRuntime,
      Buffer.concat([Buffer.from('MZ'), buildRuntimePinRecord(null, false)])
    );
    fs.writeFileSync(missingMarkerRuntime, Buffer.from('MZ_NO_PIN_RECORD'));
    fs.writeFileSync(
      conflictingRuntime,
      Buffer.concat([
        buildRuntimePinRecord(kp1.publicKeyHex, true),
        buildRuntimePinRecord(kp2.publicKeyHex, true),
      ])
    );

    const inspected = inspectRuntimePinnedPubkey(pinnedRuntime);
    expect(inspected.hasPinMarker).toBe(true);
    expect(inspected.isPinned).toBe(true);
    expect(inspected.requiresPinnedV3).toBe(true);
    expect(inspected.pinnedPubkeyHex).toBe(kp1.publicKeyHex);

    expect(verifyRuntimeBinaryPin(pinnedRuntime, kp1.publicKeyHex).pinnedPubkeyHex).toBe(
      kp1.publicKeyHex
    );
    expect(() => verifyRuntimeBinaryPin(wrongKeyRuntime, kp1.publicKeyHex)).toThrow(/SECURITY:/);
    expect(() => verifyRuntimeBinaryPin(unpinnedRuntime, kp1.publicKeyHex)).toThrow(/unpinned/i);
    expect(() => verifyRuntimeBinaryPin(missingMarkerRuntime, kp1.publicKeyHex)).toThrow(
      /missing an embedded TCI publisher pin/i
    );
    expect(() => verifyRuntimeBinaryPin(conflictingRuntime, kp1.publicKeyHex)).toThrow(
      /conflicting/i
    );

    // Stripping prior SFX footer still validates the runtime's pin record
    const uiZipPath = path.join(workDir, 'ui.zip');
    const payloadPath = path.join(workDir, 'payload.tar.zst');
    const wrappedSetup = path.join(workDir, 'wrapped-setup.exe');
    fs.writeFileSync(uiZipPath, Buffer.from('PK_UI'));
    fs.writeFileSync(payloadPath, Buffer.from('ZSTD_PAYLOAD'));
    buildSfxExecutable({
      runtimeExePath: pinnedRuntime,
      uiZipPath,
      payloadPath,
      manifest: { appName: 'PinCheck', version: '1.0.0' },
      outputExePath: wrappedSetup,
      signingPrivateKeyPem: kp1.privateKeyPem,
      verifyRuntimePin: true,
    });
    expect(verifyRuntimeBinaryPin(wrappedSetup, kp1.publicKeyHex).pinnedPubkeyHex).toBe(
      kp1.publicKeyHex
    );

    const cfg = detectAppConfig(workDir);
    const prevRuntimeEnv = process.env.TCI_RUNTIME_PATH;
    try {
      process.env.TCI_RUNTIME_PATH = pinnedRuntime;
      await expect(
        resolveOrBuildRuntimeExecutable(workDir, path.join(workDir, 'installer'), cfg, true, kp1.publicKeyHex)
      ).resolves.toBe(pinnedRuntime);

      process.env.TCI_RUNTIME_PATH = wrongKeyRuntime;
      await expect(
        resolveOrBuildRuntimeExecutable(workDir, path.join(workDir, 'installer'), cfg, true, kp1.publicKeyHex)
      ).rejects.toThrow(/SECURITY:/);

      process.env.TCI_RUNTIME_PATH = unpinnedRuntime;
      await expect(
        resolveOrBuildRuntimeExecutable(workDir, path.join(workDir, 'installer'), cfg, true, kp1.publicKeyHex)
      ).rejects.toThrow(/unpinned/i);

      process.env.TCI_RUNTIME_PATH = path.join(workDir, 'does-not-exist.exe');
      await expect(
        resolveOrBuildRuntimeExecutable(workDir, path.join(workDir, 'installer'), cfg, true, kp1.publicKeyHex)
      ).rejects.toThrow(/non-existent/i);

      delete process.env.TCI_RUNTIME_PATH;
      await expect(
        resolveOrBuildRuntimeExecutable(workDir, path.join(workDir, 'installer'), cfg, true, undefined)
      ).rejects.toThrow(/Release builds require a publisher Ed25519 key/i);

      await expect(
        resolveOrBuildRuntimeExecutable(workDir, path.join(workDir, 'installer'), cfg, true, kp1.publicKeyHex)
      ).rejects.toThrow(/unpinned runtimes are prohibited/i);
    } finally {
      if (prevRuntimeEnv !== undefined) process.env.TCI_RUNTIME_PATH = prevRuntimeEnv;
      else delete process.env.TCI_RUNTIME_PATH;
    }
  });

  it('reads real .sig updater signatures and returns undefined rather than raw SHA-256 when absent', async () => {
    const dir = makeTempDir('tci-cli-updater-sig-');
    const exePath = path.join(dir, 'MyApp-Setup.exe');
    fs.writeFileSync(exePath, 'MZ');

    const prevKey = process.env.TAURI_SIGNING_PRIVATE_KEY;
    delete process.env.TAURI_SIGNING_PRIVATE_KEY;
    try {
      expect(await resolveTauriUpdaterSignature(exePath, dir)).toBeUndefined();
      fs.writeFileSync(`${exePath}.sig`, 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=\n');
      expect(await resolveTauriUpdaterSignature(exePath, dir)).toBe(
        'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo='
      );
    } finally {
      if (prevKey !== undefined) process.env.TAURI_SIGNING_PRIVATE_KEY = prevKey;
    }
  });

  it('executes CLI bin/tci.js for --help, --version, and init --template svelte --yes', () => {
    const cliRoot = path.resolve(__dirname, '..');
    const cliBin = path.join(cliRoot, 'bin', 'tci.js');
    const pkgVersion = JSON.parse(
      fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8')
    ).version as string;

    const helpOut = execFileSync('node', [cliBin, '--help'], { encoding: 'utf8' });
    expect(helpOut).toContain('init');
    expect(helpOut).toContain('build');
    expect(helpOut).toContain('dev');
    expect(helpOut).toContain('cert');

    const verOut = execFileSync('node', [cliBin, '--version'], { encoding: 'utf8' }).trim();
    expect(verOut).toBe(pkgVersion);

    const appDir = makeTempDir('tci-cli-e2e-svelte-');
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'demo-svelte-app', version: '1.0.0' }, null, 2)
    );
    const initOut = execFileSync('node', [cliBin, 'init', '--template', 'svelte', '--yes'], {
      cwd: appDir,
      encoding: 'utf8',
    });
    expect(initOut).toContain('Custom installer initialized successfully');
    expect(fs.existsSync(path.join(appDir, 'tci.config.json'))).toBe(true);
    expect(fs.existsSync(path.join(appDir, 'installer', 'src', 'App.svelte'))).toBe(true);

    // Verify cert verify works for X.509 .cer files too
    const certDir = path.join(appDir, 'certs');
    const generated = generateDevCertificate(certDir, 'CLI Verify Test');
    const certVerifyOut = execFileSync('node', [cliBin, 'cert', 'verify', generated.cerPath], {
      cwd: appDir,
      encoding: 'utf8',
    });
    expect(certVerifyOut).toContain(generated.sha256Thumbprint);
  });

  it('resolves local Tauri CLI binaries across installer and parent project directories', () => {
    const projectDir = makeTempDir('tci-cli-tauri-resolve-');
    const installerDir = path.join(projectDir, 'installer');
    const binDir = path.join(projectDir, 'node_modules', '.bin');
    fs.mkdirSync(installerDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    const binName = process.platform === 'win32' ? 'tauri.exe' : 'tauri';
    const fakeBin = path.join(binDir, binName);
    fs.writeFileSync(fakeBin, '');

    const resolved = resolveTauriCliCommand([installerDir, projectDir]);
    expect(resolved).not.toBeNull();
    expect(resolved?.source).toBe('local');
    expect(resolved?.command).toBe(fakeBin);
    expect(resolved?.prefixArgs).toEqual([]);
  });

  it('respects --out-dir and --url in runWinget and supports legacy config aliases', () => {
    const projectDir = makeTempDir('tci-cli-winget-');
    fs.writeFileSync(
      path.join(projectDir, 'tci.config.json'),
      JSON.stringify(
        {
          appName: 'Legacy Alias App',
          appId: 'com.legacy.alias',
          version: '2.1.0',
          executableName: 'legacy-app.exe',
          uiRoot: './custom-installer',
          installMode: 'perMachine',
        },
        null,
        2
      )
    );

    const cfg = detectAppConfig(projectDir);
    expect(cfg.appName).toBe('Legacy Alias App');
    expect(cfg.identifier).toBe('com.legacy.alias');
    expect(cfg.executableName).toBe('legacy-app.exe');
    expect(cfg.uiRoot).toBe('./custom-installer');
    expect(cfg.installMode).toBe('perMachine');

    const prevCwd = process.cwd();
    try {
      process.chdir(projectDir);
      runWinget({
        outDir: './winget-out',
        url: 'https://example.com/releases/Legacy-Alias-App-Setup-2.1.0-x64.exe',
      });
    } finally {
      process.chdir(prevCwd);
    }

    const outYaml = path.join(projectDir, 'winget-out', 'com.legacy.alias.winget.yaml');
    expect(fs.existsSync(outYaml)).toBe(true);
    const yamlText = fs.readFileSync(outYaml, 'utf8');
    expect(yamlText).toContain('Scope: machine');
    expect(yamlText).toContain(
      'InstallerUrl: https://example.com/releases/Legacy-Alias-App-Setup-2.1.0-x64.exe'
    );
  });

  it('builds valid ZIP archives with pure-Node createZipArchive without archiver', async () => {
    const srcDir = makeTempDir('tci-cli-zip-src-');
    const outDir = makeTempDir('tci-cli-zip-out-');
    fs.mkdirSync(path.join(srcDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.html'), '<h1>Hello ZIP</h1>');
    fs.writeFileSync(path.join(srcDir, 'assets', 'app.js'), 'console.log(123);');

    const zipOut = path.join(outDir, 'ui.zip');
    const zipBytes = await createZipArchive(srcDir, zipOut);
    expect(zipBytes).toBeGreaterThan(0);
    const buf = fs.readFileSync(zipOut);
    expect(buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(buf.includes(Buffer.from('assets/app.js'))).toBe(true);
  });

  it('matches Rust FIPS 204 ML-DSA-65 KAT vector, builds/verifies SFX V4 Hybrid, and enforces hybrid pins', () => {
    const deterministicSeed = '42'.repeat(32);
    const derivedKat = deriveMlDsa65FromSeedHex(deterministicSeed);
    expect(derivedKat.publicKey.length).toBe(1952);
    expect(derivedKat.publicKeySha256Hex).toBe(
      '2f40048b7202cf1d33e0af88f0695e076d00fea5be3d201d667021afe09c23c1'
    );

    const workDir = makeTempDir('tci-cli-v4-hybrid-');
    const runtimePath = path.join(workDir, 'tci-runtime-hybrid.exe');
    const uiZipPath = path.join(workDir, 'ui.zip');
    const payloadPath = path.join(workDir, 'payload.tar.zst');
    const outExePath = path.join(workDir, 'HybridSetup.exe');

    const kp = generateHybridKeypair();
    fs.writeFileSync(
      runtimePath,
      Buffer.concat([
        Buffer.from('MZ_HYBRID_RUNTIME_HEADER'),
        buildRuntimePinRecord(kp.publicKeyHex, true, kp.mlDsa65PublicKeySha256Hex, true),
        Buffer.from('MZ_HYBRID_RUNTIME_TAIL'),
      ])
    );
    fs.writeFileSync(uiZipPath, Buffer.from('PK_UI_V4_HYBRID'));
    fs.writeFileSync(payloadPath, Buffer.from('ZSTD_PAYLOAD_V4_HYBRID'));

    // Verify hybrid pin inspection & mismatch checks
    expect(verifyRuntimeBinaryPin(runtimePath, kp.publicKeyHex, kp.mlDsa65PublicKeySha256Hex).requiresHybridV4).toBe(
      true
    );
    expect(() => verifyRuntimeBinaryPin(runtimePath, kp.publicKeyHex)).toThrow(
      /requires hybrid SFX V4/i
    );
    expect(() => verifyRuntimeBinaryPin(runtimePath, kp.publicKeyHex, 'aa'.repeat(32))).toThrow(
      /ML-DSA-65 pubkey SHA-256/i
    );

    const v3OnlyRuntime = path.join(workDir, 'tci-runtime-v3only.exe');
    fs.writeFileSync(v3OnlyRuntime, buildRuntimePinRecord(kp.publicKeyHex, true));
    expect(() =>
      verifyRuntimeBinaryPin(v3OnlyRuntime, kp.publicKeyHex, kp.mlDsa65PublicKeySha256Hex)
    ).toThrow(/not hybrid-pinned/i);

    const res = buildSfxExecutable({
      runtimeExePath: runtimePath,
      uiZipPath,
      payloadPath,
      manifest: { appName: 'HybridApp', version: '0.3.4' },
      outputExePath: outExePath,
      armor: true,
      signingPrivateKeyPem: kp.privateKeyPem,
      mlDsa65SeedHex: kp.mlDsa65SeedHex,
      verifyRuntimePin: true,
    });

    expect(res.formatVersion).toBe(4);
    expect(res.isV4HybridSigned).toBe(true);
    expect(res.sigblockBytes).toBeGreaterThan(5000);
    expect(res.mlDsa65PubkeySha256Hex).toBe(kp.mlDsa65PublicKeySha256Hex);

    const inspected = inspectSfxExecutable(outExePath);
    expect(inspected.hasFooter).toBe(true);
    expect(inspected.formatVersion).toBe(4);
    expect(inspected.isV4HybridSigned).toBe(true);
    expect(inspected.signatureValid).toBe(true);
    expect(inspected.ed25519SignatureValid).toBe(true);
    expect(inspected.mlDsa65SignatureValid).toBe(true);
    expect(inspected.runtimeDigestValid).toBe(true);

    // Tamper 1 byte in Ed25519 signature inside sigblock -> AND verification fails
    const sigOff = inspected.sigblockOffset!;
    const edTamperPath = path.join(workDir, 'HybridSetup-ed-bad.exe');
    const edBuf = Buffer.from(fs.readFileSync(outExePath));
    edBuf[sigOff + 10 + 7 + 32 + 2] ^= 0x01;
    fs.writeFileSync(edTamperPath, edBuf);
    const edBad = inspectSfxExecutable(edTamperPath);
    expect(edBad.ed25519SignatureValid).toBe(false);
    expect(edBad.mlDsa65SignatureValid).toBe(true);
    expect(edBad.signatureValid).toBe(false);

    // Tamper 1 byte in ML-DSA-65 setup signature inside sigblock -> AND verification fails
    // ML-DSA-65 entry layout ends with: [setup_signature (3309B)][uninstaller_signature (3309B)]
    const pqTamperPath = path.join(workDir, 'HybridSetup-pq-bad.exe');
    const pqBuf = Buffer.from(fs.readFileSync(outExePath));
    pqBuf[sigOff + inspected.sigblockSize! - 3309 - 100] ^= 0x01;
    fs.writeFileSync(pqTamperPath, pqBuf);
    const pqBad = inspectSfxExecutable(pqTamperPath);
    expect(pqBad.ed25519SignatureValid).toBe(true);
    expect(pqBad.mlDsa65SignatureValid).toBe(false);
    expect(pqBad.signatureValid).toBe(false);
  });

  it('generates 32-byte ML-DSA-65 seed files on `tci cert keygen --hybrid` and rejects git-tracked key files', () => {
    const cliRoot = path.resolve(__dirname, '..');
    const repoRoot = path.resolve(cliRoot, '..', '..');
    const cliBin = path.join(cliRoot, 'bin', 'tci.js');
    const keyOutDir = makeTempDir('tci-cli-keygen-hybrid-');

    const keygenOut = execFileSync(
      'node',
      [cliBin, 'cert', 'keygen', '--hybrid', '--out-dir', keyOutDir],
      { cwd: cliRoot, encoding: 'utf8' }
    );
    expect(keygenOut).toContain('TCI_TRUSTED_PQ_PUBKEY_SHA256=');
    expect(keygenOut).toContain('TCI_REQUIRE_HYBRID=1');

    const seedPath = path.join(keyOutDir, 'tci-signing-mldsa65.seed.hex');
    const pqPubShaPath = path.join(keyOutDir, 'tci-signing-mldsa65.pub.sha256');
    expect(fs.existsSync(path.join(keyOutDir, 'tci-signing.key.pem'))).toBe(true);
    expect(fs.existsSync(path.join(keyOutDir, 'tci-signing.pub.hex'))).toBe(true);
    expect(fs.existsSync(seedPath)).toBe(true);
    expect(fs.existsSync(pqPubShaPath)).toBe(true);

    const seedHex = fs.readFileSync(seedPath, 'utf8').trim();
    expect(seedHex).toMatch(/^[0-9a-f]{64}$/);
    const pqShaHex = fs.readFileSync(pqPubShaPath, 'utf8').trim();
    expect(pqShaHex).toBe(deriveMlDsa65FromSeedHex(seedHex).publicKeySha256Hex);

    // B-16: reject directory or git-tracked secret files
    expect(() => validatePrivateKeyFileHygiene(keyOutDir)).toThrow(/not a regular file/i);
    expect(() =>
      validatePrivateKeyFileHygiene(path.join(repoRoot, 'package.json'), repoRoot)
    ).toThrow(/tracked by git/i);
  });

  it('preserves spacing around encoded string helpers after minified keywords like return/throw/typeof', async () => {
    const uiDir = makeTempDir('tci-cli-obf-min-');
    const jsPath = path.join(uiDir, 'minified.js');
    const htmlPath = path.join(uiDir, 'index.html');

    fs.writeFileSync(
      jsPath,
      [
        'export function run(flag){if(flag)return"hello world";throw"should not run"}',
        'export const t=typeof"abcdef";',
        'export const has="fooKey"in{fooKey:1};',
        'export const calc=(a)=>a+/*gap*/+1;',
        'export const obj={"methodName"(x){return"prefix-"+x}};',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(htmlPath, '<!doctype html><html><head></head><body><div id="root"></div></body></html>');

    const res = obfuscateUiBundleDirectory(uiDir, { seedHex: 'abcdef0123456789abcdef0123456789' });
    expect(res.stringsEncoded).toBeGreaterThanOrEqual(4);

    const obfJs = fs.readFileSync(jsPath, 'utf8');
    expect(obfJs).not.toMatch(/\breturn__tci_/);
    expect(obfJs).not.toMatch(/\bthrow__tci_/);
    expect(obfJs).not.toMatch(/\btypeof__tci_/);

    const mod = await import(pathToFileURL(jsPath).href);
    expect(mod.run(true)).toBe('hello world');
    expect(() => mod.run(false)).toThrow('should not run');
    expect(mod.t).toBe('string');
    expect(mod.has).toBe(true);
    expect(mod.calc(2)).toBe(3);
    expect(mod.obj.methodName('ok')).toBe('prefix-ok');
  });

  it('resolves project root from ./installer, auto-wires tci.config.json in keygen & init, and respects --no-keygen', () => {
    const cliRoot = path.resolve(__dirname, '..');
    const cliBin = path.join(cliRoot, 'bin', 'tci.js');
    const projectDir = makeTempDir('tci-cli-autoconfig-');
    const installerDir = path.join(projectDir, 'installer');
    fs.mkdirSync(installerDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'tci.config.json'),
      JSON.stringify({ productName: 'AutoConfigApp', version: '1.0.0' }, null, 2)
    );

    // Parent directory detection from inside ./installer/
    expect(resolveProjectRoot(projectDir)).toEqual({
      projectRoot: projectDir,
      resolvedFromParent: false,
    });
    expect(resolveProjectRoot(installerDir)).toEqual({
      projectRoot: projectDir,
      resolvedFromParent: true,
    });

    // provisionSigningKeys updates tci.config.json + .gitignore and refuses overwrite without --force
    const prov = provisionSigningKeys({
      projectRoot: projectDir,
      hybrid: true,
      writeConfig: true,
      force: false,
      reuseExisting: false,
    });
    expect(prov.created).toBe(true);
    expect(prov.configUpdated).toBe(true);
    const updatedCfg = JSON.parse(fs.readFileSync(path.join(projectDir, 'tci.config.json'), 'utf8'));
    expect(updatedCfg.sign.ed25519PublicKeyHex).toBe(prov.publicKeyHex);
    expect(updatedCfg.sign.mlDsa65PublicKeySha256).toBe(prov.mlDsa65PublicKeySha256Hex);
    const gi = fs.readFileSync(path.join(projectDir, '.gitignore'), 'utf8');
    expect(gi).toContain('certs/');
    expect(gi).toContain('*.seed.hex');

    expect(() =>
      provisionSigningKeys({
        projectRoot: projectDir,
        hybrid: true,
        writeConfig: true,
        force: false,
        reuseExisting: false,
      })
    ).toThrow(/already exists/i);

    // Verify `tci init --yes` auto-generates hybrid keys + sign block, and `--no-keygen` skips it
    const autoInitDir = makeTempDir('tci-cli-init-auto-');
    fs.writeFileSync(
      path.join(autoInitDir, 'package.json'),
      JSON.stringify({ name: 'auto-init-app', version: '0.1.0' }, null, 2)
    );
    execFileSync('node', [cliBin, 'init', '--template', 'vanilla', '--yes'], {
      cwd: autoInitDir,
      encoding: 'utf8',
    });
    expect(fs.existsSync(path.join(autoInitDir, 'certs', 'tci-signing.key.pem'))).toBe(true);
    expect(fs.existsSync(path.join(autoInitDir, 'certs', 'tci-signing-mldsa65.seed.hex'))).toBe(true);
    const autoCfg = JSON.parse(fs.readFileSync(path.join(autoInitDir, 'tci.config.json'), 'utf8'));
    expect(autoCfg.sign?.ed25519PublicKeyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(autoCfg.sign?.mlDsa65PublicKeySha256).toMatch(/^[0-9a-f]{64}$/);

    const noKeyDir = makeTempDir('tci-cli-init-nokey-');
    fs.writeFileSync(
      path.join(noKeyDir, 'package.json'),
      JSON.stringify({ name: 'nokey-app', version: '0.1.0' }, null, 2)
    );
    execFileSync('node', [cliBin, 'init', '--template', 'vanilla', '--yes', '--no-keygen'], {
      cwd: noKeyDir,
      encoding: 'utf8',
    });
    expect(fs.existsSync(path.join(noKeyDir, 'certs', 'tci-signing.key.pem'))).toBe(false);
    const noKeyCfg = JSON.parse(fs.readFileSync(path.join(noKeyDir, 'tci.config.json'), 'utf8'));
    expect(noKeyCfg.sign).toBeUndefined();
  });

  it('auto-patches legacy vite.config.ts and Cargo.toml in dev/upgrade to prevent Windows EBUSY and blank devUrl', () => {
    const instDir = makeTempDir('tci-cli-dev-guard-');
    const vitePath = path.join(instDir, 'vite.config.ts');
    fs.writeFileSync(
      vitePath,
      "import { defineConfig } from 'vite';\nexport default defineConfig({\n  server: {\n    port: 1421,\n    strictPort: true,\n  },\n});\n",
      'utf8'
    );
    expect(ensureViteDevWatchIgnored(instDir)).toBe(true);
    const patchedVite = fs.readFileSync(vitePath, 'utf8');
    expect(patchedVite).toContain('src-tauri(?:[\\\\/]|$)');
    expect(patchedVite).toContain('**/src-tauri/**');
    expect(ensureViteDevWatchIgnored(instDir)).toBe(false);

    fs.mkdirSync(path.join(instDir, 'src-tauri'), { recursive: true });
    const cargoPath = path.join(instDir, 'src-tauri', 'Cargo.toml');
    fs.writeFileSync(
      cargoPath,
      '[package]\nname = "x"\nversion = "0.1.0"\n[dependencies]\ntauri = { version = "2", features = ["wry", "custom-protocol"] }\n',
      'utf8'
    );
    expect(ensureCargoCustomProtocolFeature(instDir)).toBe(true);
    const patchedCargo = fs.readFileSync(cargoPath, 'utf8');
    expect(patchedCargo).toContain('features = ["wry"]');
    expect(patchedCargo).toContain('[features]\ndefault = ["custom-protocol"]');
    expect(ensureCargoCustomProtocolFeature(instDir)).toBe(false);
  });

  it('supports canonical --template 3d and rejects legacy nebula-3d or old aliases', () => {
    const cliRoot = path.resolve(__dirname, '..');
    const cliBin = path.join(cliRoot, 'bin', 'tci.js');
    const appDir = makeTempDir('tci-cli-3d-');
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'demo-3d-app', version: '1.0.0' }, null, 2)
    );

    const out3d = execFileSync('node', [cliBin, 'init', '--template', '3d', '--yes', '--no-keygen'], {
      cwd: appDir,
      encoding: 'utf8',
    });
    expect(out3d).toContain('Custom installer initialized successfully');
    expect(fs.existsSync(path.join(appDir, 'installer', 'src', 'components', 'ThreeCanvas.tsx'))).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(path.join(appDir, 'tci.config.json'), 'utf8'));
    expect(cfg.template).toBe('3d');

    const badDir = makeTempDir('tci-cli-old-alias-');
    fs.writeFileSync(
      path.join(badDir, 'package.json'),
      JSON.stringify({ name: 'bad-alias-app', version: '1.0.0' }, null, 2)
    );
    expect(() =>
      execFileSync('node', [cliBin, 'init', '--template', 'nebula-3d', '--yes', '--no-keygen'], {
        cwd: badDir,
        encoding: 'utf8',
        stdio: 'pipe',
      })
    ).toThrow();
  });

  it('removes stale postcss/tailwind configs and old src files when switching templates with init --force', () => {
    const cliRoot = path.resolve(__dirname, '..');
    const cliBin = path.join(cliRoot, 'bin', 'tci.js');
    const projectDir = makeTempDir('tci-cli-switch-tpl-');
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'switch-test', version: '0.1.0' }, null, 2)
    );

    execFileSync('node', [cliBin, 'init', '--template', 'react', '--yes', '--no-keygen'], {
      cwd: projectDir,
      encoding: 'utf8',
    });
    expect(fs.existsSync(path.join(projectDir, 'installer', 'src', 'App.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'installer', 'src', 'components', 'LicenseStep.tsx'))).toBe(true);

    // Simulate legacy Tailwind v3 / PostCSS config remnants before switching templates
    fs.writeFileSync(path.join(projectDir, 'installer', 'postcss.config.js'), 'module.exports = {};');
    fs.writeFileSync(path.join(projectDir, 'installer', 'tailwind.config.js'), 'module.exports = {};');

    execFileSync('node', [cliBin, 'init', '--template', 'svelte', '--force', '--yes', '--no-keygen'], {
      cwd: projectDir,
      encoding: 'utf8',
    });
    expect(fs.existsSync(path.join(projectDir, 'installer', 'postcss.config.js'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'installer', 'tailwind.config.js'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'installer', 'src', 'App.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'installer', 'src', 'App.svelte'))).toBe(true);
  });

  it('canonicalizes PE Authenticode fields in runtime SHA-256 and rejects slack-space trailers', () => {
    const workDir = makeTempDir('tci-cli-pe-auth-');
    const peRuntime = Buffer.alloc(512, 0);
    peRuntime.write('MZ', 0, 'ascii');
    const eLfanew = 0x80;
    peRuntime.writeUInt32LE(eLfanew, 60);
    peRuntime.write('PE\0\0', eLfanew, 'ascii');
    const coff = eLfanew + 4;
    const opt = coff + 20;
    peRuntime.writeUInt16LE(240, coff + 16);
    peRuntime.writeUInt16LE(0x020b, opt); // PE32+
    const checksumOff = opt + 64;
    const numRvaOff = opt + 108;
    const secDirOff = opt + 144;
    peRuntime.writeUInt32LE(16, numRvaOff);

    const runtimePath = path.join(workDir, 'pe-runtime.exe');
    const uiZipPath = path.join(workDir, 'ui.zip');
    const payloadPath = path.join(workDir, 'payload.tar.zst');
    const outExePath = path.join(workDir, 'PeSetup.exe');

    const kp = generateHybridKeypair();
    const pinRecord = buildRuntimePinRecord(
      kp.publicKeyHex,
      true,
      kp.mlDsa65PublicKeySha256Hex,
      true
    );
    pinRecord.copy(peRuntime, 320);

    fs.writeFileSync(runtimePath, peRuntime);
    fs.writeFileSync(uiZipPath, Buffer.from('PK_UI_PE'));
    fs.writeFileSync(payloadPath, Buffer.from('ZSTD_PAYLOAD_PE'));

    buildSfxExecutable({
      runtimeExePath: runtimePath,
      uiZipPath,
      payloadPath,
      manifest: {
        appName: 'PeCliApp',
        appId: 'com.cli.pe',
        version: '1.0.0',
        publisher: 'CLI Pub',
        executableName: 'pecli.exe',
      },
      outputExePath: outExePath,
      signingPrivateKeyPem: kp.privateKeyPem,
      mlDsa65SeedHex: kp.mlDsa65SeedHex,
      verifyRuntimePin: true,
    });

    const baseBuf = fs.readFileSync(outExePath);
    const padLen = (8 - (baseBuf.length % 8)) % 8;
    const winCert = Buffer.alloc(32, 0);
    winCert.writeUInt32LE(32, 0);
    winCert.writeUInt16LE(0x0200, 4);
    winCert.writeUInt16LE(0x0002, 6);
    const signedBuf = Buffer.concat([baseBuf, Buffer.alloc(padLen, 0), winCert]);
    signedBuf.writeUInt32LE(0x12345678, checksumOff);
    signedBuf.writeUInt32LE(baseBuf.length + padLen, secDirOff);
    signedBuf.writeUInt32LE(32, secDirOff + 4);
    fs.writeFileSync(outExePath, signedBuf);

    const okInspect = inspectSfxExecutable(outExePath);
    expect(okInspect.runtimeDigestValid).toBe(true);
    expect(okInspect.trailerValid).toBe(true);
    expect(okInspect.signatureValid).toBe(true);
    expect(okInspect.hasAuthenticodeTrailer).toBe(true);

    // Smuggling 1 extra byte beyond WIN_CERTIFICATE must fail trailerValid & signatureValid
    fs.writeFileSync(outExePath, Buffer.concat([signedBuf, Buffer.from([0x90])]));
    const badInspect = inspectSfxExecutable(outExePath);
    expect(badInspect.trailerValid).toBe(false);
    expect(badInspect.signatureValid).toBe(false);
  });

  it('fails closed when Authenticode signExecutableIfConfigured fails or PFX is missing', async () => {
    const dir = makeTempDir('tci-cli-sign-fail-');
    const exePath = path.join(dir, 'DummySetup.exe');
    fs.writeFileSync(exePath, 'MZ');

    const cfg = detectAppConfig(dir);
    cfg.signPfxPath = path.join(dir, 'missing.pfx');
    await expect(signExecutableIfConfigured(dir, exePath, cfg)).rejects.toThrow(
      /PFX file not found/i
    );

    const cfgCmd = detectAppConfig(dir);
    cfgCmd.signCommand = 'node -e "process.exit(1)"';
    await expect(signExecutableIfConfigured(dir, exePath, cfgCmd)).rejects.toThrow();
  });
});
