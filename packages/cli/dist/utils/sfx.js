"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SFX_V3_DOMAIN_UNINSTALLER = exports.SFX_V3_DOMAIN_SETUP = exports.ARMOR_SECTION_MANIFEST = exports.ARMOR_SECTION_UI = exports.TCI_FOOTER_SIZE_V3 = exports.TCI_FOOTER_SIZE = exports.TCI_FOOTER_MAGIC_V3 = exports.TCI_FOOTER_MAGIC_V2 = exports.TCI_FOOTER_MAGIC = void 0;
exports.generateEd25519Keypair = generateEd25519Keypair;
exports.extractRawEd25519PublicKey = extractRawEd25519PublicKey;
exports.transformArmorBytes = transformArmorBytes;
exports.transformArmorV3Bytes = transformArmorV3Bytes;
exports.buildV3SigningMessage = buildV3SigningMessage;
exports.applyExecutableIcon = applyExecutableIcon;
exports.buildSfxExecutable = buildSfxExecutable;
exports.inspectSfxExecutable = inspectSfxExecutable;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const ResEdit = __importStar(require("resedit"));
exports.TCI_FOOTER_MAGIC = Buffer.from([
    0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
    0x56, 0x31, 0x00, 0x01, 0xfe, 0x20, 0x26, 0x00, // "V1\0\x01\xfe\x20\x26\0"
]);
exports.TCI_FOOTER_MAGIC_V2 = Buffer.from([
    0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
    0x56, 0x32, 0x00, 0x02, 0xfe, 0x20, 0x26, 0x00, // "V2\0\x02\xfe\x20\x26\0"
]);
exports.TCI_FOOTER_MAGIC_V3 = Buffer.from([
    0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
    0x56, 0x33, 0x00, 0x03, 0xfe, 0x20, 0x26, 0x00, // "V3\0\x03\xfe\x20\x26\0"
]);
exports.TCI_FOOTER_SIZE = 136;
exports.TCI_FOOTER_SIZE_V3 = 360;
exports.ARMOR_SECTION_UI = 1;
exports.ARMOR_SECTION_MANIFEST = 2;
exports.SFX_V3_DOMAIN_SETUP = Buffer.from('TCI_SFX_V3_SETUP', 'ascii');
exports.SFX_V3_DOMAIN_UNINSTALLER = Buffer.from('TCI_SFX_V3_UNINST', 'ascii');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
function generateEd25519Keypair() {
    const { publicKey, privateKey } = node_crypto_1.default.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const rawPub = publicKey.subarray(publicKey.length - 32);
    return {
        publicKeyHex: rawPub.toString('hex'),
        privateKeyPem: privateKey,
    };
}
function extractRawEd25519PublicKey(privateKeyPem) {
    const pubKeyObj = node_crypto_1.default.createPublicKey(privateKeyPem);
    const spki = pubKeyObj.export({ type: 'spki', format: 'der' });
    return spki.subarray(spki.length - 32);
}
/**
 * Symmetric SHA-256 CTR-mode keystream transform matching Rust core `footer::transform_armor_bytes`.
 */
function transformArmorBytes(data, payloadSha256, uiSha256, runtimeSize, sectionTag) {
    const out = Buffer.from(data);
    const runtimeLe = Buffer.alloc(8);
    runtimeLe.writeBigUInt64LE(runtimeSize, 0);
    const tagBuf = Buffer.from([sectionTag]);
    const domain = Buffer.from('TCI_ARMOR_V2', 'ascii');
    const counterLe = Buffer.alloc(8);
    let blockIdx = 0n;
    for (let offset = 0; offset < out.length; offset += 32) {
        counterLe.writeBigUInt64LE(blockIdx, 0);
        const keystream = node_crypto_1.default
            .createHash('sha256')
            .update(domain)
            .update(payloadSha256)
            .update(uiSha256)
            .update(runtimeLe)
            .update(tagBuf)
            .update(counterLe)
            .digest();
        const end = Math.min(offset + 32, out.length);
        for (let i = offset; i < end; i++) {
            out[i] ^= keystream[i - offset];
        }
        blockIdx++;
    }
    return out;
}
/**
 * Symmetric SHA-256 CTR-mode keystream transform matching Rust core `footer::transform_armor_v3_bytes`.
 */
function transformArmorV3Bytes(data, manifestSha256, uiSha256, runtimeSize, sectionTag) {
    const out = Buffer.from(data);
    const runtimeLe = Buffer.alloc(8);
    runtimeLe.writeBigUInt64LE(runtimeSize, 0);
    const tagBuf = Buffer.from([sectionTag]);
    const domain = Buffer.from('TCI_ARMOR_V3', 'ascii');
    const counterLe = Buffer.alloc(8);
    let blockIdx = 0n;
    for (let offset = 0; offset < out.length; offset += 32) {
        counterLe.writeBigUInt64LE(blockIdx, 0);
        const keystream = node_crypto_1.default
            .createHash('sha256')
            .update(domain)
            .update(manifestSha256)
            .update(uiSha256)
            .update(runtimeLe)
            .update(tagBuf)
            .update(counterLe)
            .digest();
        const end = Math.min(offset + 32, out.length);
        for (let i = offset; i < end; i++) {
            out[i] ^= keystream[i - offset];
        }
        blockIdx++;
    }
    return out;
}
function buildV3SigningMessage(params) {
    const u64Buf = (v) => {
        const b = Buffer.alloc(8);
        b.writeBigUInt64LE(v, 0);
        return b;
    };
    return Buffer.concat([
        params.domain,
        u64Buf(params.runtimeSize),
        params.runtimeSha256,
        u64Buf(params.uiOffset),
        u64Buf(params.uiSize),
        params.uiSha256,
        u64Buf(params.payloadOffset),
        u64Buf(params.payloadSize),
        params.payloadSha256,
        u64Buf(params.manifestOffset),
        u64Buf(params.manifestSize),
        params.manifestSha256,
    ]);
}
function validateCanonicalLayout(runtimeSize, uiOffset, uiSize, payloadOffset, payloadSize, manifestOffset, manifestSize, footerStart) {
    if (runtimeSize <= 0 || runtimeSize > footerStart)
        return false;
    if (uiOffset !== runtimeSize)
        return false;
    if (payloadOffset !== uiOffset + uiSize)
        return false;
    if (manifestOffset !== payloadOffset + payloadSize)
        return false;
    if (manifestOffset + manifestSize !== footerStart)
        return false;
    return true;
}
/**
 * Replaces the main icon group of a PE executable with the icons from an .ico file.
 * The icon group ID/language already present in the stub (tauri-build uses 32512) is
 * preserved so the runtime can load it for the window/taskbar icon.
 */
function applyExecutableIcon(exe, icoPath) {
    const ntExe = ResEdit.NtExecutable.from(exe, { ignoreCert: true });
    const res = ResEdit.NtExecutableResource.from(ntExe);
    const iconFile = ResEdit.Data.IconFile.from(node_fs_1.default.readFileSync(icoPath));
    const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
    const groupId = groups.length > 0 ? groups[0].id : 32512;
    const lang = groups.length > 0 ? groups[0].lang : 1033;
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, iconFile.icons.map((i) => i.data));
    res.outputResource(ntExe);
    return Buffer.from(ntExe.generate());
}
function buildSfxExecutable(input) {
    let runtimeBuf = node_fs_1.default.readFileSync(input.runtimeExePath);
    // Strip any existing appended TciFooter (V1, V2, or V3) back to bare stub
    if (runtimeBuf.length >= exports.TCI_FOOTER_SIZE_V3) {
        const tailMagicV3 = runtimeBuf.subarray(runtimeBuf.length - 16);
        if (tailMagicV3.equals(exports.TCI_FOOTER_MAGIC_V3)) {
            const prevFooter = runtimeBuf.subarray(runtimeBuf.length - exports.TCI_FOOTER_SIZE_V3);
            const origRuntimeSize = Number(prevFooter.readBigUInt64LE(0));
            if (origRuntimeSize > 0 && origRuntimeSize <= runtimeBuf.length - exports.TCI_FOOTER_SIZE_V3) {
                runtimeBuf = runtimeBuf.subarray(0, origRuntimeSize);
            }
        }
    }
    if (runtimeBuf.length >= exports.TCI_FOOTER_SIZE) {
        const tailMagic = runtimeBuf.subarray(runtimeBuf.length - 16);
        if (tailMagic.equals(exports.TCI_FOOTER_MAGIC) || tailMagic.equals(exports.TCI_FOOTER_MAGIC_V2)) {
            const prevFooter = runtimeBuf.subarray(runtimeBuf.length - exports.TCI_FOOTER_SIZE);
            const origRuntimeSize = Number(prevFooter.readBigUInt64LE(0));
            if (origRuntimeSize > 0 && origRuntimeSize <= runtimeBuf.length - exports.TCI_FOOTER_SIZE) {
                runtimeBuf = runtimeBuf.subarray(0, origRuntimeSize);
            }
        }
    }
    if (input.iconPath && node_fs_1.default.existsSync(input.iconPath)) {
        try {
            runtimeBuf = applyExecutableIcon(runtimeBuf, input.iconPath);
        }
        catch (err) {
            console.warn(`  ⚠ Could not embed icon into setup executable: ${err.message}`);
        }
    }
    const plaintextUiBuf = input.uiZipPath && node_fs_1.default.existsSync(input.uiZipPath)
        ? node_fs_1.default.readFileSync(input.uiZipPath)
        : Buffer.alloc(0);
    const payloadBuf = node_fs_1.default.readFileSync(input.payloadPath);
    const runtimeSha256 = node_crypto_1.default.createHash('sha256').update(runtimeBuf).digest();
    const payloadSha256 = node_crypto_1.default.createHash('sha256').update(payloadBuf).digest();
    const uiSha256 = plaintextUiBuf.length > 0
        ? node_crypto_1.default.createHash('sha256').update(plaintextUiBuf).digest()
        : Buffer.alloc(32, 0);
    const enrichedManifest = {
        ...input.manifest,
        payloadSha256: payloadSha256.toString('hex'),
    };
    const plaintextManifestBuf = Buffer.from(JSON.stringify(enrichedManifest), 'utf8');
    const manifestSha256 = node_crypto_1.default.createHash('sha256').update(plaintextManifestBuf).digest();
    const runtimeSize = BigInt(runtimeBuf.length);
    const useV3 = Boolean(input.signingPrivateKeyPem && input.signingPrivateKeyPem.trim().length > 0);
    const useArmor = useV3 || input.armor !== false;
    const writtenUiBuf = plaintextUiBuf.length > 0 && useArmor
        ? useV3
            ? transformArmorV3Bytes(plaintextUiBuf, manifestSha256, uiSha256, runtimeSize, exports.ARMOR_SECTION_UI)
            : transformArmorBytes(plaintextUiBuf, payloadSha256, uiSha256, runtimeSize, exports.ARMOR_SECTION_UI)
        : plaintextUiBuf;
    const writtenManifestBuf = useArmor
        ? useV3
            ? transformArmorV3Bytes(plaintextManifestBuf, manifestSha256, uiSha256, runtimeSize, exports.ARMOR_SECTION_MANIFEST)
            : transformArmorBytes(plaintextManifestBuf, payloadSha256, uiSha256, runtimeSize, exports.ARMOR_SECTION_MANIFEST)
        : plaintextManifestBuf;
    const uiOffset = runtimeSize;
    const uiSize = BigInt(writtenUiBuf.length);
    const payloadOffset = uiOffset + uiSize;
    const payloadSize = BigInt(payloadBuf.length);
    const manifestOffset = payloadOffset + payloadSize;
    const manifestSize = BigInt(writtenManifestBuf.length);
    let footer;
    let ed25519PubkeyHex;
    if (useV3 && input.signingPrivateKeyPem) {
        const rawPubkey = extractRawEd25519PublicKey(input.signingPrivateKeyPem);
        ed25519PubkeyHex = rawPubkey.toString('hex');
        const setupMsg = buildV3SigningMessage({
            domain: exports.SFX_V3_DOMAIN_SETUP,
            runtimeSize,
            runtimeSha256,
            uiOffset,
            uiSize,
            uiSha256,
            payloadOffset,
            payloadSize,
            payloadSha256,
            manifestOffset,
            manifestSize,
            manifestSha256,
        });
        const setupSig = node_crypto_1.default.sign(null, setupMsg, input.signingPrivateKeyPem);
        const strippedManifestOffset = uiOffset + uiSize;
        const uninstMsg = buildV3SigningMessage({
            domain: exports.SFX_V3_DOMAIN_UNINSTALLER,
            runtimeSize,
            runtimeSha256,
            uiOffset,
            uiSize,
            uiSha256,
            payloadOffset: strippedManifestOffset,
            payloadSize: 0n,
            payloadSha256: Buffer.alloc(32, 0),
            manifestOffset: strippedManifestOffset,
            manifestSize,
            manifestSha256,
        });
        const uninstSig = node_crypto_1.default.sign(null, uninstMsg, input.signingPrivateKeyPem);
        footer = Buffer.alloc(exports.TCI_FOOTER_SIZE_V3, 0);
        footer.writeBigUInt64LE(runtimeSize, 0);
        footer.writeBigUInt64LE(uiOffset, 8);
        footer.writeBigUInt64LE(uiSize, 16);
        footer.writeBigUInt64LE(payloadOffset, 24);
        footer.writeBigUInt64LE(payloadSize, 32);
        footer.writeBigUInt64LE(manifestOffset, 40);
        footer.writeBigUInt64LE(manifestSize, 48);
        payloadSha256.copy(footer, 56);
        uiSha256.copy(footer, 88);
        manifestSha256.copy(footer, 120);
        runtimeSha256.copy(footer, 152);
        rawPubkey.copy(footer, 184);
        setupSig.copy(footer, 216);
        uninstSig.copy(footer, 280);
        exports.TCI_FOOTER_MAGIC_V3.copy(footer, 344);
    }
    else {
        footer = Buffer.alloc(exports.TCI_FOOTER_SIZE, 0);
        footer.writeBigUInt64LE(runtimeSize, 0);
        footer.writeBigUInt64LE(uiOffset, 8);
        footer.writeBigUInt64LE(uiSize, 16);
        footer.writeBigUInt64LE(payloadOffset, 24);
        footer.writeBigUInt64LE(payloadSize, 32);
        footer.writeBigUInt64LE(manifestOffset, 40);
        footer.writeBigUInt64LE(manifestSize, 48);
        payloadSha256.copy(footer, 56);
        uiSha256.copy(footer, 88);
        (useArmor ? exports.TCI_FOOTER_MAGIC_V2 : exports.TCI_FOOTER_MAGIC).copy(footer, 120);
    }
    node_fs_1.default.mkdirSync(node_path_1.default.dirname(input.outputExePath), { recursive: true });
    const finalBuf = Buffer.concat([runtimeBuf, writtenUiBuf, payloadBuf, writtenManifestBuf, footer]);
    node_fs_1.default.writeFileSync(input.outputExePath, finalBuf);
    const setupSha256Hex = node_crypto_1.default.createHash('sha256').update(finalBuf).digest('hex');
    return {
        totalExeBytes: finalBuf.length,
        runtimeBytes: runtimeBuf.length,
        uiBytes: writtenUiBuf.length,
        payloadBytes: payloadBuf.length,
        manifestBytes: writtenManifestBuf.length,
        payloadSha256Hex: payloadSha256.toString('hex'),
        uiSha256Hex: uiSha256.toString('hex'),
        manifestSha256Hex: manifestSha256.toString('hex'),
        runtimeSha256Hex: runtimeSha256.toString('hex'),
        setupSha256Hex,
        formatVersion: useV3 ? 3 : useArmor ? 2 : 1,
        isV2Armored: useArmor,
        isV3Signed: useV3,
        ed25519PubkeyHex,
    };
}
/**
 * Inspects a built setup executable for V1/V2/V3 TCI SFX footer, canonical bounds,
 * V3 Ed25519 cryptographic signature, and trailing Authenticode signatures.
 */
function inspectSfxExecutable(exePath) {
    const buf = node_fs_1.default.readFileSync(exePath);
    const fileSizeBytes = buf.length;
    const empty = {
        hasFooter: false,
        formatVersion: 0,
        isV2Armored: false,
        isV3Signed: false,
        hasAuthenticodeTrailer: false,
        footerOffset: -1,
        fileSizeBytes,
        runtimeSize: 0,
        uiOffset: 0,
        uiSize: 0,
        payloadOffset: 0,
        payloadSize: 0,
        manifestOffset: 0,
        manifestSize: 0,
        payloadSha256Hex: '',
        uiSha256Hex: '',
    };
    if (fileSizeBytes < exports.TCI_FOOTER_SIZE) {
        return empty;
    }
    const scanStart = Math.max(0, fileSizeBytes - 131072);
    for (let end = fileSizeBytes; end >= scanStart + exports.TCI_FOOTER_SIZE; end--) {
        const magic = buf.subarray(end - 16, end);
        const isV3 = end >= exports.TCI_FOOTER_SIZE_V3 && magic.equals(exports.TCI_FOOTER_MAGIC_V3);
        const isV2 = magic.equals(exports.TCI_FOOTER_MAGIC_V2);
        const isV1 = magic.equals(exports.TCI_FOOTER_MAGIC);
        if (!isV3 && !isV2 && !isV1)
            continue;
        const footerSize = isV3 ? exports.TCI_FOOTER_SIZE_V3 : exports.TCI_FOOTER_SIZE;
        const footerStart = end - footerSize;
        const footerSlice = buf.subarray(footerStart, end);
        const runtimeSizeBig = footerSlice.readBigUInt64LE(0);
        const uiOffsetBig = footerSlice.readBigUInt64LE(8);
        const uiSizeBig = footerSlice.readBigUInt64LE(16);
        const payloadOffsetBig = footerSlice.readBigUInt64LE(24);
        const payloadSizeBig = footerSlice.readBigUInt64LE(32);
        const manifestOffsetBig = footerSlice.readBigUInt64LE(40);
        const manifestSizeBig = footerSlice.readBigUInt64LE(48);
        const runtimeSize = Number(runtimeSizeBig);
        const uiOffset = Number(uiOffsetBig);
        const uiSize = Number(uiSizeBig);
        const payloadOffset = Number(payloadOffsetBig);
        const payloadSize = Number(payloadSizeBig);
        const manifestOffset = Number(manifestOffsetBig);
        const manifestSize = Number(manifestSizeBig);
        if (!validateCanonicalLayout(runtimeSize, uiOffset, uiSize, payloadOffset, payloadSize, manifestOffset, manifestSize, footerStart)) {
            continue;
        }
        const payloadSha256 = footerSlice.subarray(56, 88);
        const uiSha256 = footerSlice.subarray(88, 120);
        if (isV3) {
            const manifestSha256 = footerSlice.subarray(120, 152);
            const runtimeSha256 = footerSlice.subarray(152, 184);
            const pubkey = footerSlice.subarray(184, 216);
            const setupSig = footerSlice.subarray(216, 280);
            const uninstSig = footerSlice.subarray(280, 344);
            const actualRuntimeDigest = node_crypto_1.default
                .createHash('sha256')
                .update(buf.subarray(0, runtimeSize))
                .digest();
            const runtimeDigestValid = actualRuntimeDigest.equals(runtimeSha256);
            let signatureValid = false;
            try {
                const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, pubkey]);
                const pubKeyObj = node_crypto_1.default.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
                const useSetup = payloadSize > 0 || uninstSig.every((b) => b === 0);
                const msg = buildV3SigningMessage({
                    domain: useSetup ? exports.SFX_V3_DOMAIN_SETUP : exports.SFX_V3_DOMAIN_UNINSTALLER,
                    runtimeSize: runtimeSizeBig,
                    runtimeSha256,
                    uiOffset: uiOffsetBig,
                    uiSize: uiSizeBig,
                    uiSha256,
                    payloadOffset: payloadOffsetBig,
                    payloadSize: payloadSizeBig,
                    payloadSha256,
                    manifestOffset: manifestOffsetBig,
                    manifestSize: manifestSizeBig,
                    manifestSha256,
                });
                signatureValid =
                    runtimeDigestValid && node_crypto_1.default.verify(null, msg, pubKeyObj, useSetup ? setupSig : uninstSig);
            }
            catch {
                signatureValid = false;
            }
            return {
                hasFooter: true,
                formatVersion: 3,
                isV2Armored: true,
                isV3Signed: true,
                signatureValid,
                runtimeDigestValid,
                ed25519PubkeyHex: pubkey.toString('hex'),
                hasAuthenticodeTrailer: end < fileSizeBytes,
                footerOffset: footerStart,
                fileSizeBytes,
                runtimeSize,
                uiOffset,
                uiSize,
                payloadOffset,
                payloadSize,
                manifestOffset,
                manifestSize,
                payloadSha256Hex: payloadSha256.toString('hex'),
                uiSha256Hex: uiSha256.toString('hex'),
                manifestSha256Hex: manifestSha256.toString('hex'),
                runtimeSha256Hex: runtimeSha256.toString('hex'),
            };
        }
        return {
            hasFooter: true,
            formatVersion: isV2 ? 2 : 1,
            isV2Armored: isV2,
            isV3Signed: false,
            hasAuthenticodeTrailer: end < fileSizeBytes,
            footerOffset: footerStart,
            fileSizeBytes,
            runtimeSize,
            uiOffset,
            uiSize,
            payloadOffset,
            payloadSize,
            manifestOffset,
            manifestSize,
            payloadSha256Hex: payloadSha256.toString('hex'),
            uiSha256Hex: uiSha256.toString('hex'),
        };
    }
    return empty;
}
