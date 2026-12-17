import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import {
  ensureProjectGitignore,
  mergeTciConfigSign,
  resolveProjectRoot,
  type TciUserConfig,
  upsertTciConfigCertificate,
} from '../utils/config';
import { tryExecOutput } from '../utils/exec';
import {
  deriveMlDsa65FromSeedHex,
  extractRawEd25519PublicKey,
  generateEd25519Keypair,
  generateHybridKeypair,
  inspectRuntimePinnedPubkey,
  inspectSfxExecutable,
} from '../utils/sfx';

export interface CertCommandOptions {
  outDir?: string;
  subject?: string;
  store?: string;
  scope?: string;
  hybrid?: boolean;
  writeConfig?: boolean;
  force?: boolean;
}

export interface ProvisionSigningKeysOptions {
  projectRoot: string;
  outDir?: string;
  hybrid?: boolean;
  writeConfig?: boolean;
  force?: boolean;
  reuseExisting?: boolean;
}

export interface ProvisionSigningKeysResult {
  keyPath: string;
  pubPath: string;
  publicKeyHex: string;
  pqSeedPath?: string;
  pqPubShaPath?: string;
  mlDsa65PublicKeySha256Hex?: string;
  signConfig: NonNullable<TciUserConfig['sign']>;
  created: boolean;
  configUpdated: boolean;
}

export interface ParsedCertInfo {
  format: 'PEM' | 'DER';
  derBytes: Buffer;
  sha256Thumbprint: string;
  subject?: string;
  issuer?: string;
  validTo?: string;
}

/**
 * Discovers Windows SDK `signtool.exe` on PATH or inside Windows Kits 10/11 bin directories.
 */
export function findSignToolExecutable(): string | null {
  const fromPath = tryExecOutput('where', ['signtool']);
  if (fromPath) {
    const first = fromPath.split(/\r?\n/).find((line) => line.trim().toLowerCase().endsWith('signtool.exe'));
    if (first && fs.existsSync(first.trim())) {
      return first.trim();
    }
  }

  const kitRoots = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
    'C:\\Program Files\\Windows Kits\\10\\bin',
  ];

  for (const root of kitRoots) {
    if (!fs.existsSync(root)) continue;
    const versions = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d+\./.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();

    for (const ver of versions) {
      for (const arch of ['x64', 'arm64', 'x86']) {
        const candidate = path.join(root, ver, arch, 'signtool.exe');
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }

    const legacyDirect = path.join(root, 'x64', 'signtool.exe');
    if (fs.existsSync(legacyDirect)) return legacyDirect;
  }

  return null;
}

/**
 * Parses an X.509 `.cer` / `.crt` file in either PEM or DER format and computes thumbprints.
 */
export function parseCertificateFile(certPath: string): ParsedCertInfo {
  const raw = fs.readFileSync(certPath);
  const text = raw.toString('utf8').replace(/^\uFEFF/, '').trimStart();

  let format: 'PEM' | 'DER' = 'DER';
  let derBytes = raw;

  if (text.startsWith('-----BEGIN CERTIFICATE-----')) {
    format = 'PEM';
    const match = text.match(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/);
    if (!match) {
      throw new Error(`Invalid PEM certificate markers in ${certPath}`);
    }
    const b64 = match[1].replace(/\s+/g, '');
    derBytes = Buffer.from(b64, 'base64');
  }

  if (derBytes.length < 32 || derBytes[0] !== 0x30) {
    throw new Error(`File does not contain a valid ASN.1 DER X.509 certificate: ${certPath}`);
  }

  const sha256Thumbprint = crypto.createHash('sha256').update(derBytes).digest('hex');

  let subject: string | undefined;
  let issuer: string | undefined;
  let validTo: string | undefined;
  if (typeof crypto.X509Certificate === 'function') {
    const x509 = new crypto.X509Certificate(derBytes);
    subject = x509.subject;
    issuer = x509.issuer;
    validTo = x509.validTo;
  }

  return { format, derBytes, sha256Thumbprint, subject, issuer, validTo };
}

function derLen(len: number): Buffer {
  if (len < 128) return Buffer.from([len]);
  const bytes: number[] = [];
  let tmp = len;
  while (tmp > 0) {
    bytes.unshift(tmp & 0xff);
    tmp >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derOid(oidBytes: number[]): Buffer {
  return derWrap(0x06, Buffer.from(oidBytes));
}

function derInt(buf: Buffer): Buffer {
  const padded = buf[0] >= 0x80 ? Buffer.concat([Buffer.from([0x00]), buf]) : buf;
  return derWrap(0x02, padded);
}

function derNameCn(cn: string): Buffer {
  // OID 2.5.4.3 = 0x55 0x04 0x03
  const attrTypeAndVal = derWrap(
    0x30,
    Buffer.concat([derOid([0x55, 0x04, 0x03]), derWrap(0x0c, Buffer.from(cn, 'utf8'))])
  );
  const rdn = derWrap(0x31, attrTypeAndVal);
  return derWrap(0x30, rdn);
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const s =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derWrap(0x17, Buffer.from(s, 'ascii'));
}

function derBitString(content: Buffer): Buffer {
  return derWrap(0x03, Buffer.concat([Buffer.from([0x00]), content]));
}

/**
 * Generates a self-signed X.509 development certificate (`.cer` DER + `.key.pem` PKCS#8)
 * using Node built-in `crypto` with zero external binary dependencies.
 */
export function generateDevCertificate(
  outDir: string,
  subjectCn = 'Tauri Custom Installer Dev'
): { cerPath: string; keyPath: string; sha256Thumbprint: string } {
  fs.mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const serial = crypto.randomBytes(8);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 0x01;

  // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
  const sha256WithRsaAlg = derWrap(
    0x30,
    Buffer.concat([
      derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
      Buffer.from([0x05, 0x00]),
    ])
  );

  const now = new Date();
  const expires = new Date(now.getTime() + 365 * 5 * 24 * 60 * 60 * 1000);
  const name = derNameCn(subjectCn);
  const validity = derWrap(0x30, Buffer.concat([derUtcTime(now), derUtcTime(expires)]));

  const tbsCertificate = derWrap(
    0x30,
    Buffer.concat([
      derWrap(0xa0, derInt(Buffer.from([0x02]))), // version v3
      derInt(serial),
      sha256WithRsaAlg,
      name,
      validity,
      name,
      publicKey,
    ])
  );

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derWrap(
    0x30,
    Buffer.concat([tbsCertificate, sha256WithRsaAlg, derBitString(signature)])
  );

  const safeSlug = subjectCn.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tci-dev';
  const cerPath = path.join(outDir, `${safeSlug}.cer`);
  const keyPath = path.join(outDir, `${safeSlug}.key.pem`);

  fs.writeFileSync(cerPath, certDer);
  fs.writeFileSync(keyPath, privateKey, { encoding: 'utf8', mode: 0o600 });

  const sha256Thumbprint = crypto.createHash('sha256').update(certDer).digest('hex');

  return { cerPath, keyPath, sha256Thumbprint };
}

export function provisionSigningKeys(
  options: ProvisionSigningKeysOptions
): ProvisionSigningKeysResult {
  const projectRoot = path.resolve(options.projectRoot);
  const outDir = path.resolve(projectRoot, options.outDir || './certs');
  const hybrid = options.hybrid !== false;
  const keyPath = path.join(outDir, 'tci-signing.key.pem');
  const pubPath = path.join(outDir, 'tci-signing.pub.hex');
  const pqSeedPath = path.join(outDir, 'tci-signing-mldsa65.seed.hex');
  const pqPubShaPath = path.join(outDir, 'tci-signing-mldsa65.pub.sha256');

  const hasExistingEd = fs.existsSync(keyPath);
  const hasExistingPq = fs.existsSync(pqSeedPath);

  let publicKeyHex: string;
  let mlDsa65PublicKeySha256Hex: string | undefined;
  let created = false;

  if (hasExistingEd && !options.force) {
    if (!options.reuseExisting) {
      throw new Error(
        `Signing key already exists at ${keyPath}. Pass --force to overwrite existing publisher keys.`
      );
    }
    const pem = fs.readFileSync(keyPath, 'utf8');
    publicKeyHex = extractRawEd25519PublicKey(pem).toString('hex').toLowerCase();
    if (!fs.existsSync(pubPath)) {
      fs.writeFileSync(pubPath, `${publicKeyHex}\n`, 'utf8');
    }
    if (hybrid) {
      if (hasExistingPq) {
        const seedHex = fs.readFileSync(pqSeedPath, 'utf8').trim();
        mlDsa65PublicKeySha256Hex = deriveMlDsa65FromSeedHex(seedHex).publicKeySha256Hex;
      } else {
        const pqKp = generateHybridKeypair();
        mlDsa65PublicKeySha256Hex = pqKp.mlDsa65PublicKeySha256Hex;
        fs.writeFileSync(pqSeedPath, `${pqKp.mlDsa65SeedHex}\n`, { encoding: 'utf8', mode: 0o600 });
        created = true;
      }
      if (mlDsa65PublicKeySha256Hex && !fs.existsSync(pqPubShaPath)) {
        fs.writeFileSync(pqPubShaPath, `${mlDsa65PublicKeySha256Hex}\n`, 'utf8');
      }
    }
  } else {
    fs.mkdirSync(outDir, { recursive: true });
    if (hybrid) {
      const kp = generateHybridKeypair();
      publicKeyHex = kp.publicKeyHex;
      mlDsa65PublicKeySha256Hex = kp.mlDsa65PublicKeySha256Hex;
      fs.writeFileSync(keyPath, kp.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
      fs.writeFileSync(pubPath, `${kp.publicKeyHex}\n`, 'utf8');
      // Store ONLY the 32-byte (64-hex) FIPS 204 ML-DSA-65 seed, never the 4 KB expanded key
      fs.writeFileSync(pqSeedPath, `${kp.mlDsa65SeedHex}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.writeFileSync(pqPubShaPath, `${kp.mlDsa65PublicKeySha256Hex}\n`, 'utf8');
    } else {
      const kp = generateEd25519Keypair();
      publicKeyHex = kp.publicKeyHex;
      fs.writeFileSync(keyPath, kp.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
      fs.writeFileSync(pubPath, `${kp.publicKeyHex}\n`, 'utf8');
    }
    created = true;
  }

  const signConfig: NonNullable<TciUserConfig['sign']> = {
    ed25519PrivateKeyPath: path.relative(projectRoot, keyPath).replace(/\\/g, '/'),
    ed25519PrivateKeyEnv: 'TCI_SIGNING_PRIVATE_KEY',
    ed25519PublicKeyHex: publicKeyHex,
    ...(mlDsa65PublicKeySha256Hex
      ? {
          mlDsa65SeedPath: path.relative(projectRoot, pqSeedPath).replace(/\\/g, '/'),
          mlDsa65SeedEnv: 'TCI_SIGNING_MLDSA65_SEED',
          mlDsa65PublicKeySha256: mlDsa65PublicKeySha256Hex,
        }
      : {}),
  };

  if (fs.existsSync(path.join(projectRoot, 'tci.config.json')) || fs.existsSync(path.join(projectRoot, '.gitignore'))) {
    ensureProjectGitignore(projectRoot);
  }

  const configUpdated = options.writeConfig !== false ? mergeTciConfigSign(projectRoot, signConfig) : false;

  return {
    keyPath,
    pubPath,
    publicKeyHex,
    pqSeedPath: mlDsa65PublicKeySha256Hex ? pqSeedPath : undefined,
    pqPubShaPath: mlDsa65PublicKeySha256Hex ? pqPubShaPath : undefined,
    mlDsa65PublicKeySha256Hex,
    signConfig,
    created,
    configUpdated,
  };
}

export async function runCert(
  action = 'check',
  target?: string,
  options: CertCommandOptions = {}
): Promise<void> {
  const mode = action.toLowerCase();
  const { projectRoot, resolvedFromParent } = resolveProjectRoot(process.cwd());
  if (resolvedFromParent && mode !== 'verify') {
    console.log(pc.gray(`  ℹ Detected project root at parent directory: ${projectRoot}`));
  }

  const resolveCertOutDir = (): string => {
    if (!options.outDir || options.outDir === './certs') {
      return path.resolve(projectRoot, './certs');
    }
    return path.resolve(process.cwd(), options.outDir);
  };

  if (mode === 'generate') {
    const outDir = resolveCertOutDir();
    const subject = options.subject || 'Tauri Custom Installer Dev';
    const generated = generateDevCertificate(outDir, subject);
    ensureProjectGitignore(projectRoot);

    const store = (options.store as 'Root' | 'TrustedPublisher' | 'CA' | 'My') || 'TrustedPublisher';
    const scope = (options.scope as 'currentUser' | 'localMachine') || 'currentUser';
    const certEntry = {
      path: path.relative(projectRoot, generated.cerPath).replace(/\\/g, '/'),
      store,
      scope,
      sha256Thumbprint: generated.sha256Thumbprint,
    };
    const configUpdated =
      options.writeConfig === true ? upsertTciConfigCertificate(projectRoot, certEntry) : false;

    console.log(pc.green('\n✔ Self-signed development certificate generated:\n'));
    console.log(`  Certificate (.cer): ${pc.cyan(generated.cerPath)}`);
    console.log(`  Private Key (.pem): ${pc.yellow(generated.keyPath)} ${pc.gray('(do NOT commit to git!)')}`);
    console.log(`  SHA-256 Thumbprint: ${pc.white(generated.sha256Thumbprint)}`);
    if (configUpdated) {
      console.log(pc.green(`  ✔ Added certificate pin entry to tci.config.json (certificates[])`));
    } else {
      console.log(pc.cyan('\ntci.config.json entry (or re-run with --write-config to add automatically):\n'));
      console.log(JSON.stringify({ certificates: [certEntry] }, null, 2));
    }
    return;
  }

  if (mode === 'keygen') {
    const isHybrid = Boolean(options.hybrid);
    const outDirArg = resolveCertOutDir();

    let result: ProvisionSigningKeysResult;
    try {
      result = provisionSigningKeys({
        projectRoot,
        outDir: outDirArg,
        hybrid: isHybrid,
        writeConfig: options.writeConfig !== false,
        force: Boolean(options.force),
        reuseExisting: false,
      });
    } catch (err) {
      console.error(pc.red(`❌ ${err instanceof Error ? err.message : String(err)}`));
      process.exit(1);
    }

    if (isHybrid && result.pqSeedPath && result.pqPubShaPath && result.mlDsa65PublicKeySha256Hex) {
      console.log(
        pc.green('\n✔ Hybrid Ed25519 + FIPS 204 ML-DSA-65 SFX V4 signing keys generated:\n')
      );
      console.log(`  Ed25519 Private Key (.pem):    ${pc.yellow(result.keyPath)} ${pc.gray('(do NOT commit to git!)')}`);
      console.log(`  Ed25519 Public Key (.hex):     ${pc.cyan(result.pubPath)}`);
      console.log(`  ML-DSA-65 Seed (32B .hex):     ${pc.yellow(result.pqSeedPath)} ${pc.gray('(do NOT commit to git!)')}`);
      console.log(`  ML-DSA-65 Pub SHA-256 (.sha256): ${pc.cyan(result.pqPubShaPath)}`);
      console.log(`  Ed25519 Pubkey Hex:            ${pc.white(result.publicKeyHex)}`);
      console.log(`  ML-DSA-65 Pubkey SHA-256:      ${pc.white(result.mlDsa65PublicKeySha256Hex)}`);
      if (result.configUpdated) {
        console.log(pc.green(`  ✔ Updated tci.config.json ("sign") and .gitignore automatically`));
      }
      console.log(pc.cyan('\nRuntime pinning & build configuration:\n'));
      console.log(`  TCI_TRUSTED_PUBKEY_HEX=${result.publicKeyHex}`);
      console.log(`  TCI_TRUSTED_PQ_PUBKEY_SHA256=${result.mlDsa65PublicKeySha256Hex}`);
      console.log(`  TCI_REQUIRE_HYBRID=1`);
      console.log(JSON.stringify({ sign: result.signConfig }, null, 2));
      return;
    }

    console.log(pc.green('\n✔ Ed25519 SFX V3 publisher signing keypair generated:\n'));
    console.log(`  Private Key (.pem): ${pc.yellow(result.keyPath)} ${pc.gray('(do NOT commit to git!)')}`);
    console.log(`  Public Key (.hex):  ${pc.cyan(result.pubPath)}`);
    console.log(`  Ed25519 Pubkey Hex: ${pc.white(result.publicKeyHex)}`);
    if (result.configUpdated) {
      console.log(pc.green(`  ✔ Updated tci.config.json ("sign") and .gitignore automatically`));
    }
    console.log(pc.cyan('\nRuntime pinning & build configuration:\n'));
    console.log(`  TCI_TRUSTED_PUBKEY_HEX=${result.publicKeyHex}`);
    console.log(JSON.stringify({ sign: result.signConfig }, null, 2));
    return;
  }

  if (mode === 'verify') {
    if (!target) {
      console.error(
        pc.red('❌ Missing target path. Usage: tci cert verify <setup.exe | certificate.cer>')
      );
      process.exit(1);
    }
    const cwdTarget = path.resolve(process.cwd(), target);
    const rootTarget = path.resolve(projectRoot, target);
    const absTarget = fs.existsSync(cwdTarget) ? cwdTarget : rootTarget;
    if (!fs.existsSync(absTarget)) {
      console.error(pc.red(`❌ File not found: ${cwdTarget}`));
      process.exit(1);
    }

    const ext = path.extname(absTarget).toLowerCase();
    const isCertFile = ext === '.cer' || ext === '.crt' || ext === '.pem' || ext === '.der';
    if (isCertFile) {
      const parsed = parseCertificateFile(absTarget);
      console.log(pc.green(`\n✔ Certificate verified: ${absTarget}\n`));
      if (parsed.subject) console.log(`  Subject:            ${parsed.subject}`);
      if (parsed.issuer) console.log(`  Issuer:             ${parsed.issuer}`);
      if (parsed.validTo) console.log(`  Valid To:           ${parsed.validTo}`);
      console.log(`  Format:             ${parsed.format} X.509`);
      console.log(`  SHA-256 Thumbprint: ${pc.green(parsed.sha256Thumbprint)}\n`);
      return;
    }

    const info = inspectSfxExecutable(absTarget);
    let pinInfo: ReturnType<typeof inspectRuntimePinnedPubkey> | undefined;
    try {
      pinInfo = inspectRuntimePinnedPubkey(absTarget);
    } catch (err) {
      console.error(pc.red(`❌ Runtime pin inspection failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exit(1);
    }

    console.log(pc.cyan(`\n🔐 Inspecting SFX & Signature Layout: ${absTarget}\n`));
    console.log(`  File Size:            ${info.fileSizeBytes} bytes`);
    if (pinInfo?.hasPinMarker) {
      console.log(
        `  Runtime Pin Marker:   ${
          pinInfo.isPinned && pinInfo.hasPqPin
            ? pc.green(
                `PINNED HYBRID (Ed25519=${pinInfo.pinnedPubkeyHex}, ML-DSA-65 SHA-256=${pinInfo.pinnedPqPubkeySha256Hex})`
              )
            : pinInfo.isPinned
              ? pc.green(`PINNED (${pinInfo.pinnedPubkeyHex})`)
              : pc.yellow('UNPINNED (debug stub)')
        }`
      );
    } else {
      console.log(`  Runtime Pin Marker:   ${pc.yellow('NOT PRESENT')}`);
    }
    console.log(
      `  TCI SFX Footer:       ${
        info.hasFooter
          ? info.isV4HybridSigned
            ? pc.green('VALID (V4 Hybrid Ed25519 + FIPS 204 ML-DSA-65 Signed + Armored)')
            : info.isV3Signed
              ? pc.green('VALID (V3 Ed25519 Signed + Armored)')
              : info.isV2Armored
                ? pc.red('REJECTED (Unsigned V2 Armored; SFX V3/V4 required)')
                : pc.red('REJECTED (Unsigned V1; SFX V3/V4 required)')
          : pc.red('NOT FOUND')
      }`
    );
    if (info.hasFooter) {
      console.log(`  Format Version:       V${info.formatVersion}`);
      console.log(`  Footer Offset:        ${info.footerOffset}`);
      console.log(`  Authenticode Trailer: ${info.hasAuthenticodeTrailer ? pc.green('PRESENT (coexistence valid)') : pc.yellow('Not detected (unsigned)')}`);
      if (info.isV4HybridSigned || info.isV3Signed) {
        console.log(
          `  Ed25519 Signature:    ${(info.ed25519SignatureValid ?? info.signatureValid) ? pc.green('VALID') : pc.red('INVALID')}`
        );
        if (info.isV4HybridSigned) {
          console.log(
            `  ML-DSA-65 Signature:  ${info.mlDsa65SignatureValid ? pc.green('VALID') : pc.red('INVALID')}`
          );
          console.log(`  ML-DSA-65 Pub SHA256: ${info.mlDsa65PubkeySha256Hex}`);
          console.log(`  Sigblock Size:        ${info.sigblockSize} bytes`);
        }
        console.log(
          `  Runtime SHA-256:      ${info.runtimeDigestValid ? pc.green('MATCH') : pc.red('MISMATCH')} (${info.runtimeSha256Hex})`
        );
        console.log(`  Signer Public Key:    ${info.ed25519PubkeyHex}`);
        console.log(`  Manifest SHA-256:     ${info.manifestSha256Hex}`);
      }
      console.log(`  Payload SHA-256:      ${info.payloadSha256Hex}`);
      console.log(`  UI Archive SHA-256:   ${info.uiSha256Hex}`);
      if ((!info.isV3Signed && !info.isV4HybridSigned) || !info.signatureValid) {
        process.exit(1);
      }
    } else {
      process.exit(1);
    }
    return;
  }

  if (mode === 'check') {
    console.log(pc.cyan('\n🔐 Certificate & Signing Environment Check\n'));
    const signtool = findSignToolExecutable();
    if (signtool) {
      console.log(`  ✔ signtool.exe: ${pc.green(signtool)}`);
    } else {
      console.log(`  ⚠ signtool.exe: ${pc.yellow('Not found in PATH or Windows Kits 10')}`);
    }

    if (target) {
      const absCert = path.resolve(process.cwd(), target);
      if (!fs.existsSync(absCert)) {
        console.error(pc.red(`  ❌ Certificate file not found: ${absCert}`));
        process.exit(1);
      }
      const parsed = parseCertificateFile(absCert);
      console.log(`  ✔ Format:             ${parsed.format}`);
      if (parsed.subject) console.log(`  ✔ Subject:            ${parsed.subject}`);
      if (parsed.validTo) console.log(`  ✔ Valid To:           ${parsed.validTo}`);
      console.log(`  ✔ SHA-256 Thumbprint: ${pc.green(parsed.sha256Thumbprint)}`);
    }
    return;
  }

  console.error(pc.red(`❌ Unknown cert subcommand '${action}'. Use: check, generate, keygen, or verify.`));
  process.exit(1);
}
