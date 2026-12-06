import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'bun:test';
import { generateDevCertificate, parseCertificateFile } from '../src/commands/cert';
import {
  resolveAndValidateSigningKey,
  resolveTauriUpdaterSignature,
  syncAppIconsToInstaller,
} from '../src/commands/build';
import { runClean } from '../src/commands/clean';
import { runWinget } from '../src/commands/winget';
import { detectAppConfig } from '../src/utils/config';
import {
  escapeCmdBatchArg,
  resolveTauriCliCommand,
  splitCommandLine,
} from '../src/utils/exec';
import { createPayloadArchiveDetailed } from '../src/utils/archiver';
import { obfuscateUiBundleDirectory } from '../src/utils/obfuscator';
import {
  buildSfxExecutable,
  generateEd25519Keypair,
  inspectSfxExecutable,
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

  it('builds V2 SHA-256 CTR armored SFX executables and detects Authenticode trailers', () => {
    const workDir = makeTempDir('tci-cli-sfx-');
    const runtimePath = path.join(workDir, 'tci-runtime.exe');
    const uiZipPath = path.join(workDir, 'ui.zip');
    const payloadPath = path.join(workDir, 'payload.tar.zst');
    const outExePath = path.join(workDir, 'MyApp-Setup.exe');

    fs.writeFileSync(runtimePath, Buffer.from('MZ_RUNTIME_STUB_BYTES_0123456789'));
    fs.writeFileSync(uiZipPath, Buffer.from('PK_FAKE_UI_ARCHIVE_PLAINTEXT_MARKER_XYZ'));
    fs.writeFileSync(payloadPath, Buffer.from('ZSTD_FAKE_PAYLOAD_DATA'));

    const buildRes = buildSfxExecutable({
      runtimeExePath: runtimePath,
      uiZipPath,
      payloadPath,
      manifest: { appName: 'ConfidentialAppName', version: '0.2.0' },
      outputExePath: outExePath,
      armor: true,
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
});
