"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.findSignToolExecutable = findSignToolExecutable;
exports.parseCertificateFile = parseCertificateFile;
exports.generateDevCertificate = generateDevCertificate;
exports.provisionSigningKeys = provisionSigningKeys;
exports.runCert = runCert;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const picocolors_1 = __importDefault(require("picocolors"));
const config_1 = require("../utils/config");
const exec_1 = require("../utils/exec");
const sfx_1 = require("../utils/sfx");
/**
 * Discovers Windows SDK `signtool.exe` on PATH or inside Windows Kits 10/11 bin directories.
 */
function findSignToolExecutable() {
    const fromPath = (0, exec_1.tryExecOutput)('where', ['signtool']);
    if (fromPath) {
        const first = fromPath.split(/\r?\n/).find((line) => line.trim().toLowerCase().endsWith('signtool.exe'));
        if (first && node_fs_1.default.existsSync(first.trim())) {
            return first.trim();
        }
    }
    const kitRoots = [
        'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
        'C:\\Program Files\\Windows Kits\\10\\bin',
    ];
    for (const root of kitRoots) {
        if (!node_fs_1.default.existsSync(root))
            continue;
        const versions = node_fs_1.default
            .readdirSync(root, { withFileTypes: true })
            .filter((d) => d.isDirectory() && /^\d+\./.test(d.name))
            .map((d) => d.name)
            .sort()
            .reverse();
        for (const ver of versions) {
            for (const arch of ['x64', 'arm64', 'x86']) {
                const candidate = node_path_1.default.join(root, ver, arch, 'signtool.exe');
                if (node_fs_1.default.existsSync(candidate)) {
                    return candidate;
                }
            }
        }
        const legacyDirect = node_path_1.default.join(root, 'x64', 'signtool.exe');
        if (node_fs_1.default.existsSync(legacyDirect))
            return legacyDirect;
    }
    return null;
}
/**
 * Parses an X.509 `.cer` / `.crt` file in either PEM or DER format and computes thumbprints.
 */
function parseCertificateFile(certPath) {
    const raw = node_fs_1.default.readFileSync(certPath);
    const text = raw.toString('utf8').replace(/^\uFEFF/, '').trimStart();
    let format = 'DER';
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
    const sha256Thumbprint = node_crypto_1.default.createHash('sha256').update(derBytes).digest('hex');
    let subject;
    let issuer;
    let validTo;
    if (typeof node_crypto_1.default.X509Certificate === 'function') {
        const x509 = new node_crypto_1.default.X509Certificate(derBytes);
        subject = x509.subject;
        issuer = x509.issuer;
        validTo = x509.validTo;
    }
    return { format, derBytes, sha256Thumbprint, subject, issuer, validTo };
}
function derLen(len) {
    if (len < 128)
        return Buffer.from([len]);
    const bytes = [];
    let tmp = len;
    while (tmp > 0) {
        bytes.unshift(tmp & 0xff);
        tmp >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function derWrap(tag, content) {
    return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}
function derOid(oidBytes) {
    return derWrap(0x06, Buffer.from(oidBytes));
}
function derInt(buf) {
    const padded = buf[0] >= 0x80 ? Buffer.concat([Buffer.from([0x00]), buf]) : buf;
    return derWrap(0x02, padded);
}
function derNameCn(cn) {
    // OID 2.5.4.3 = 0x55 0x04 0x03
    const attrTypeAndVal = derWrap(0x30, Buffer.concat([derOid([0x55, 0x04, 0x03]), derWrap(0x0c, Buffer.from(cn, 'utf8'))]));
    const rdn = derWrap(0x31, attrTypeAndVal);
    return derWrap(0x30, rdn);
}
function derUtcTime(date) {
    const pad = (n) => String(n).padStart(2, '0');
    const s = pad(date.getUTCFullYear() % 100) +
        pad(date.getUTCMonth() + 1) +
        pad(date.getUTCDate()) +
        pad(date.getUTCHours()) +
        pad(date.getUTCMinutes()) +
        pad(date.getUTCSeconds()) +
        'Z';
    return derWrap(0x17, Buffer.from(s, 'ascii'));
}
function derBitString(content) {
    return derWrap(0x03, Buffer.concat([Buffer.from([0x00]), content]));
}
/**
 * Generates a self-signed X.509 development certificate (`.cer` DER + `.key.pem` PKCS#8)
 * using Node built-in `crypto` with zero external binary dependencies.
 */
function generateDevCertificate(outDir, subjectCn = 'Tauri Custom Installer Dev') {
    node_fs_1.default.mkdirSync(outDir, { recursive: true });
    const { publicKey, privateKey } = node_crypto_1.default.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const serial = node_crypto_1.default.randomBytes(8);
    serial[0] &= 0x7f;
    if (serial[0] === 0)
        serial[0] = 0x01;
    // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
    const sha256WithRsaAlg = derWrap(0x30, Buffer.concat([
        derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
        Buffer.from([0x05, 0x00]),
    ]));
    const now = new Date();
    const expires = new Date(now.getTime() + 365 * 5 * 24 * 60 * 60 * 1000);
    const name = derNameCn(subjectCn);
    const validity = derWrap(0x30, Buffer.concat([derUtcTime(now), derUtcTime(expires)]));
    const tbsCertificate = derWrap(0x30, Buffer.concat([
        derWrap(0xa0, derInt(Buffer.from([0x02]))), // version v3
        derInt(serial),
        sha256WithRsaAlg,
        name,
        validity,
        name,
        publicKey,
    ]));
    const signature = node_crypto_1.default.sign('sha256', tbsCertificate, privateKey);
    const certDer = derWrap(0x30, Buffer.concat([tbsCertificate, sha256WithRsaAlg, derBitString(signature)]));
    const safeSlug = subjectCn.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tci-dev';
    const cerPath = node_path_1.default.join(outDir, `${safeSlug}.cer`);
    const keyPath = node_path_1.default.join(outDir, `${safeSlug}.key.pem`);
    node_fs_1.default.writeFileSync(cerPath, certDer);
    node_fs_1.default.writeFileSync(keyPath, privateKey, { encoding: 'utf8', mode: 0o600 });
    const sha256Thumbprint = node_crypto_1.default.createHash('sha256').update(certDer).digest('hex');
    return { cerPath, keyPath, sha256Thumbprint };
}
function provisionSigningKeys(options) {
    const projectRoot = node_path_1.default.resolve(options.projectRoot);
    const outDir = node_path_1.default.resolve(projectRoot, options.outDir || './certs');
    const hybrid = options.hybrid !== false;
    const keyPath = node_path_1.default.join(outDir, 'tci-signing.key.pem');
    const pubPath = node_path_1.default.join(outDir, 'tci-signing.pub.hex');
    const pqSeedPath = node_path_1.default.join(outDir, 'tci-signing-mldsa65.seed.hex');
    const pqPubShaPath = node_path_1.default.join(outDir, 'tci-signing-mldsa65.pub.sha256');
    const hasExistingEd = node_fs_1.default.existsSync(keyPath);
    const hasExistingPq = node_fs_1.default.existsSync(pqSeedPath);
    let publicKeyHex;
    let mlDsa65PublicKeySha256Hex;
    let created = false;
    if (hasExistingEd && !options.force) {
        if (!options.reuseExisting) {
            throw new Error(`Signing key already exists at ${keyPath}. Pass --force to overwrite existing publisher keys.`);
        }
        const pem = node_fs_1.default.readFileSync(keyPath, 'utf8');
        publicKeyHex = (0, sfx_1.extractRawEd25519PublicKey)(pem).toString('hex').toLowerCase();
        if (!node_fs_1.default.existsSync(pubPath)) {
            node_fs_1.default.writeFileSync(pubPath, `${publicKeyHex}\n`, 'utf8');
        }
        if (hybrid) {
            if (hasExistingPq) {
                const seedHex = node_fs_1.default.readFileSync(pqSeedPath, 'utf8').trim();
                mlDsa65PublicKeySha256Hex = (0, sfx_1.deriveMlDsa65FromSeedHex)(seedHex).publicKeySha256Hex;
            }
            else {
                const pqKp = (0, sfx_1.generateHybridKeypair)();
                mlDsa65PublicKeySha256Hex = pqKp.mlDsa65PublicKeySha256Hex;
                node_fs_1.default.writeFileSync(pqSeedPath, `${pqKp.mlDsa65SeedHex}\n`, { encoding: 'utf8', mode: 0o600 });
                created = true;
            }
            if (mlDsa65PublicKeySha256Hex && !node_fs_1.default.existsSync(pqPubShaPath)) {
                node_fs_1.default.writeFileSync(pqPubShaPath, `${mlDsa65PublicKeySha256Hex}\n`, 'utf8');
            }
        }
    }
    else {
        node_fs_1.default.mkdirSync(outDir, { recursive: true });
        if (hybrid) {
            const kp = (0, sfx_1.generateHybridKeypair)();
            publicKeyHex = kp.publicKeyHex;
            mlDsa65PublicKeySha256Hex = kp.mlDsa65PublicKeySha256Hex;
            node_fs_1.default.writeFileSync(keyPath, kp.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
            node_fs_1.default.writeFileSync(pubPath, `${kp.publicKeyHex}\n`, 'utf8');
            // Store ONLY the 32-byte (64-hex) FIPS 204 ML-DSA-65 seed, never the 4 KB expanded key
            node_fs_1.default.writeFileSync(pqSeedPath, `${kp.mlDsa65SeedHex}\n`, { encoding: 'utf8', mode: 0o600 });
            node_fs_1.default.writeFileSync(pqPubShaPath, `${kp.mlDsa65PublicKeySha256Hex}\n`, 'utf8');
        }
        else {
            const kp = (0, sfx_1.generateEd25519Keypair)();
            publicKeyHex = kp.publicKeyHex;
            node_fs_1.default.writeFileSync(keyPath, kp.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
            node_fs_1.default.writeFileSync(pubPath, `${kp.publicKeyHex}\n`, 'utf8');
        }
        created = true;
    }
    const signConfig = {
        ed25519PrivateKeyPath: node_path_1.default.relative(projectRoot, keyPath).replace(/\\/g, '/'),
        ed25519PrivateKeyEnv: 'TCI_SIGNING_PRIVATE_KEY',
        ed25519PublicKeyHex: publicKeyHex,
        ...(mlDsa65PublicKeySha256Hex
            ? {
                mlDsa65SeedPath: node_path_1.default.relative(projectRoot, pqSeedPath).replace(/\\/g, '/'),
                mlDsa65SeedEnv: 'TCI_SIGNING_MLDSA65_SEED',
                mlDsa65PublicKeySha256: mlDsa65PublicKeySha256Hex,
            }
            : {}),
    };
    if (node_fs_1.default.existsSync(node_path_1.default.join(projectRoot, 'tci.config.json')) || node_fs_1.default.existsSync(node_path_1.default.join(projectRoot, '.gitignore'))) {
        (0, config_1.ensureProjectGitignore)(projectRoot);
    }
    const configUpdated = options.writeConfig !== false ? (0, config_1.mergeTciConfigSign)(projectRoot, signConfig) : false;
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
async function runCert(action = 'check', target, options = {}) {
    const mode = action.toLowerCase();
    const { projectRoot, resolvedFromParent } = (0, config_1.resolveProjectRoot)(process.cwd());
    if (resolvedFromParent && mode !== 'verify') {
        console.log(picocolors_1.default.gray(`  ℹ Detected project root at parent directory: ${projectRoot}`));
    }
    const resolveCertOutDir = () => {
        if (!options.outDir || options.outDir === './certs') {
            return node_path_1.default.resolve(projectRoot, './certs');
        }
        return node_path_1.default.resolve(process.cwd(), options.outDir);
    };
    if (mode === 'generate') {
        const outDir = resolveCertOutDir();
        const subject = options.subject || 'Tauri Custom Installer Dev';
        const generated = generateDevCertificate(outDir, subject);
        (0, config_1.ensureProjectGitignore)(projectRoot);
        const store = options.store || 'TrustedPublisher';
        const scope = options.scope || 'currentUser';
        const certEntry = {
            path: node_path_1.default.relative(projectRoot, generated.cerPath).replace(/\\/g, '/'),
            store,
            scope,
            sha256Thumbprint: generated.sha256Thumbprint,
        };
        const configUpdated = options.writeConfig === true ? (0, config_1.upsertTciConfigCertificate)(projectRoot, certEntry) : false;
        console.log(picocolors_1.default.green('\n✔ Self-signed development certificate generated:\n'));
        console.log(`  Certificate (.cer): ${picocolors_1.default.cyan(generated.cerPath)}`);
        console.log(`  Private Key (.pem): ${picocolors_1.default.yellow(generated.keyPath)} ${picocolors_1.default.gray('(do NOT commit to git!)')}`);
        console.log(`  SHA-256 Thumbprint: ${picocolors_1.default.white(generated.sha256Thumbprint)}`);
        if (configUpdated) {
            console.log(picocolors_1.default.green(`  ✔ Added certificate pin entry to tci.config.json (certificates[])`));
        }
        else {
            console.log(picocolors_1.default.cyan('\ntci.config.json entry (or re-run with --write-config to add automatically):\n'));
            console.log(JSON.stringify({ certificates: [certEntry] }, null, 2));
        }
        return;
    }
    if (mode === 'keygen') {
        const isHybrid = Boolean(options.hybrid);
        const outDirArg = resolveCertOutDir();
        let result;
        try {
            result = provisionSigningKeys({
                projectRoot,
                outDir: outDirArg,
                hybrid: isHybrid,
                writeConfig: options.writeConfig !== false,
                force: Boolean(options.force),
                reuseExisting: false,
            });
        }
        catch (err) {
            console.error(picocolors_1.default.red(`❌ ${err instanceof Error ? err.message : String(err)}`));
            process.exit(1);
        }
        if (isHybrid && result.pqSeedPath && result.pqPubShaPath && result.mlDsa65PublicKeySha256Hex) {
            console.log(picocolors_1.default.green('\n✔ Hybrid Ed25519 + FIPS 204 ML-DSA-65 SFX V4 signing keys generated:\n'));
            console.log(`  Ed25519 Private Key (.pem):    ${picocolors_1.default.yellow(result.keyPath)} ${picocolors_1.default.gray('(do NOT commit to git!)')}`);
            console.log(`  Ed25519 Public Key (.hex):     ${picocolors_1.default.cyan(result.pubPath)}`);
            console.log(`  ML-DSA-65 Seed (32B .hex):     ${picocolors_1.default.yellow(result.pqSeedPath)} ${picocolors_1.default.gray('(do NOT commit to git!)')}`);
            console.log(`  ML-DSA-65 Pub SHA-256 (.sha256): ${picocolors_1.default.cyan(result.pqPubShaPath)}`);
            console.log(`  Ed25519 Pubkey Hex:            ${picocolors_1.default.white(result.publicKeyHex)}`);
            console.log(`  ML-DSA-65 Pubkey SHA-256:      ${picocolors_1.default.white(result.mlDsa65PublicKeySha256Hex)}`);
            if (result.configUpdated) {
                console.log(picocolors_1.default.green(`  ✔ Updated tci.config.json ("sign") and .gitignore automatically`));
            }
            console.log(picocolors_1.default.cyan('\nRuntime pinning & build configuration:\n'));
            console.log(`  TCI_TRUSTED_PUBKEY_HEX=${result.publicKeyHex}`);
            console.log(`  TCI_TRUSTED_PQ_PUBKEY_SHA256=${result.mlDsa65PublicKeySha256Hex}`);
            console.log(`  TCI_REQUIRE_HYBRID=1`);
            console.log(JSON.stringify({ sign: result.signConfig }, null, 2));
            return;
        }
        console.log(picocolors_1.default.green('\n✔ Ed25519 SFX V3 publisher signing keypair generated:\n'));
        console.log(`  Private Key (.pem): ${picocolors_1.default.yellow(result.keyPath)} ${picocolors_1.default.gray('(do NOT commit to git!)')}`);
        console.log(`  Public Key (.hex):  ${picocolors_1.default.cyan(result.pubPath)}`);
        console.log(`  Ed25519 Pubkey Hex: ${picocolors_1.default.white(result.publicKeyHex)}`);
        if (result.configUpdated) {
            console.log(picocolors_1.default.green(`  ✔ Updated tci.config.json ("sign") and .gitignore automatically`));
        }
        console.log(picocolors_1.default.cyan('\nRuntime pinning & build configuration:\n'));
        console.log(`  TCI_TRUSTED_PUBKEY_HEX=${result.publicKeyHex}`);
        console.log(JSON.stringify({ sign: result.signConfig }, null, 2));
        return;
    }
    if (mode === 'verify') {
        if (!target) {
            console.error(picocolors_1.default.red('❌ Missing target path. Usage: tci cert verify <setup.exe | certificate.cer>'));
            process.exit(1);
        }
        const cwdTarget = node_path_1.default.resolve(process.cwd(), target);
        const rootTarget = node_path_1.default.resolve(projectRoot, target);
        const absTarget = node_fs_1.default.existsSync(cwdTarget) ? cwdTarget : rootTarget;
        if (!node_fs_1.default.existsSync(absTarget)) {
            console.error(picocolors_1.default.red(`❌ File not found: ${cwdTarget}`));
            process.exit(1);
        }
        const ext = node_path_1.default.extname(absTarget).toLowerCase();
        const isCertFile = ext === '.cer' || ext === '.crt' || ext === '.pem' || ext === '.der';
        if (isCertFile) {
            const parsed = parseCertificateFile(absTarget);
            console.log(picocolors_1.default.green(`\n✔ Certificate verified: ${absTarget}\n`));
            if (parsed.subject)
                console.log(`  Subject:            ${parsed.subject}`);
            if (parsed.issuer)
                console.log(`  Issuer:             ${parsed.issuer}`);
            if (parsed.validTo)
                console.log(`  Valid To:           ${parsed.validTo}`);
            console.log(`  Format:             ${parsed.format} X.509`);
            console.log(`  SHA-256 Thumbprint: ${picocolors_1.default.green(parsed.sha256Thumbprint)}\n`);
            return;
        }
        const info = (0, sfx_1.inspectSfxExecutable)(absTarget);
        let pinInfo;
        try {
            pinInfo = (0, sfx_1.inspectRuntimePinnedPubkey)(absTarget);
        }
        catch (err) {
            console.error(picocolors_1.default.red(`❌ Runtime pin inspection failed: ${err instanceof Error ? err.message : String(err)}`));
            process.exit(1);
        }
        console.log(picocolors_1.default.cyan(`\n🔐 Inspecting SFX & Signature Layout: ${absTarget}\n`));
        console.log(`  File Size:            ${info.fileSizeBytes} bytes`);
        if (pinInfo?.hasPinMarker) {
            console.log(`  Runtime Pin Marker:   ${pinInfo.isPinned && pinInfo.hasPqPin
                ? picocolors_1.default.green(`PINNED HYBRID (Ed25519=${pinInfo.pinnedPubkeyHex}, ML-DSA-65 SHA-256=${pinInfo.pinnedPqPubkeySha256Hex})`)
                : pinInfo.isPinned
                    ? picocolors_1.default.green(`PINNED (${pinInfo.pinnedPubkeyHex})`)
                    : picocolors_1.default.yellow('UNPINNED (debug stub)')}`);
        }
        else {
            console.log(`  Runtime Pin Marker:   ${picocolors_1.default.yellow('NOT PRESENT')}`);
        }
        console.log(`  TCI SFX Footer:       ${info.hasFooter
            ? info.isV4HybridSigned
                ? picocolors_1.default.green('VALID (V4 Hybrid Ed25519 + FIPS 204 ML-DSA-65 Signed + Armored)')
                : info.isV3Signed
                    ? picocolors_1.default.green('VALID (V3 Ed25519 Signed + Armored)')
                    : info.isV2Armored
                        ? picocolors_1.default.red('REJECTED (Unsigned V2 Armored; SFX V3/V4 required)')
                        : picocolors_1.default.red('REJECTED (Unsigned V1; SFX V3/V4 required)')
            : picocolors_1.default.red('NOT FOUND')}`);
        if (info.hasFooter) {
            console.log(`  Format Version:       V${info.formatVersion}`);
            console.log(`  Footer Offset:        ${info.footerOffset}`);
            console.log(`  Authenticode Trailer: ${info.hasAuthenticodeTrailer ? picocolors_1.default.green('PRESENT (coexistence valid)') : picocolors_1.default.yellow('Not detected (unsigned)')}`);
            if (info.isV4HybridSigned || info.isV3Signed) {
                console.log(`  Ed25519 Signature:    ${(info.ed25519SignatureValid ?? info.signatureValid) ? picocolors_1.default.green('VALID') : picocolors_1.default.red('INVALID')}`);
                if (info.isV4HybridSigned) {
                    console.log(`  ML-DSA-65 Signature:  ${info.mlDsa65SignatureValid ? picocolors_1.default.green('VALID') : picocolors_1.default.red('INVALID')}`);
                    console.log(`  ML-DSA-65 Pub SHA256: ${info.mlDsa65PubkeySha256Hex}`);
                    console.log(`  Sigblock Size:        ${info.sigblockSize} bytes`);
                }
                console.log(`  Runtime SHA-256:      ${info.runtimeDigestValid ? picocolors_1.default.green('MATCH') : picocolors_1.default.red('MISMATCH')} (${info.runtimeSha256Hex})`);
                console.log(`  Signer Public Key:    ${info.ed25519PubkeyHex}`);
                console.log(`  Manifest SHA-256:     ${info.manifestSha256Hex}`);
            }
            console.log(`  Payload SHA-256:      ${info.payloadSha256Hex}`);
            console.log(`  UI Archive SHA-256:   ${info.uiSha256Hex}`);
            if ((!info.isV3Signed && !info.isV4HybridSigned) || !info.signatureValid) {
                process.exit(1);
            }
        }
        else {
            process.exit(1);
        }
        return;
    }
    if (mode === 'check') {
        console.log(picocolors_1.default.cyan('\n🔐 Certificate & Signing Environment Check\n'));
        const signtool = findSignToolExecutable();
        if (signtool) {
            console.log(`  ✔ signtool.exe: ${picocolors_1.default.green(signtool)}`);
        }
        else {
            console.log(`  ⚠ signtool.exe: ${picocolors_1.default.yellow('Not found in PATH or Windows Kits 10')}`);
        }
        if (target) {
            const absCert = node_path_1.default.resolve(process.cwd(), target);
            if (!node_fs_1.default.existsSync(absCert)) {
                console.error(picocolors_1.default.red(`  ❌ Certificate file not found: ${absCert}`));
                process.exit(1);
            }
            const parsed = parseCertificateFile(absCert);
            console.log(`  ✔ Format:             ${parsed.format}`);
            if (parsed.subject)
                console.log(`  ✔ Subject:            ${parsed.subject}`);
            if (parsed.validTo)
                console.log(`  ✔ Valid To:           ${parsed.validTo}`);
            console.log(`  ✔ SHA-256 Thumbprint: ${picocolors_1.default.green(parsed.sha256Thumbprint)}`);
        }
        return;
    }
    console.error(picocolors_1.default.red(`❌ Unknown cert subcommand '${action}'. Use: check, generate, keygen, or verify.`));
    process.exit(1);
}
