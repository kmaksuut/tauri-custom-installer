export declare const TCI_FOOTER_MAGIC: Buffer<ArrayBuffer>;
export declare const TCI_FOOTER_MAGIC_V2: Buffer<ArrayBuffer>;
export declare const TCI_FOOTER_MAGIC_V3: Buffer<ArrayBuffer>;
export declare const TCI_FOOTER_MAGIC_V4: Buffer<ArrayBuffer>;
export declare const TCI_RUNTIME_PIN_MAGIC: Buffer<ArrayBuffer>;
export declare const TCI_RUNTIME_PIN_END: Buffer<ArrayBuffer>;
export declare const TCI_RUNTIME_PIN_RECORD_SIZE = 97;
export declare const TCI_FOOTER_SIZE = 136;
export declare const TCI_FOOTER_SIZE_V3 = 360;
export declare const TCI_FOOTER_SIZE_V4 = 216;
export declare const TCI_SIGBLOCK_MAGIC: Buffer<ArrayBuffer>;
export declare const MAX_SIGBLOCK_BYTES: number;
export declare const SIG_ALG_ED25519 = 1;
export declare const SIG_ALG_ML_DSA_65 = 2;
export declare const ED25519_PUBKEY_BYTES = 32;
export declare const ED25519_SIG_BYTES = 64;
export declare const ML_DSA_65_PUBKEY_BYTES = 1952;
export declare const ML_DSA_65_SIG_BYTES = 3309;
export declare const ARMOR_SECTION_UI = 1;
export declare const ARMOR_SECTION_MANIFEST = 2;
export declare const SFX_V3_DOMAIN_SETUP: Buffer<ArrayBuffer>;
export declare const SFX_V3_DOMAIN_UNINSTALLER: Buffer<ArrayBuffer>;
export declare const SFX_V4_DOMAIN_SETUP: Buffer<ArrayBuffer>;
export declare const SFX_V4_DOMAIN_UNINSTALLER: Buffer<ArrayBuffer>;
export interface Ed25519Keypair {
    publicKeyHex: string;
    privateKeyPem: string;
}
export interface HybridSigningKeypair extends Ed25519Keypair {
    mlDsa65SeedHex: string;
    mlDsa65PublicKeyBytes: Buffer;
    mlDsa65PublicKeySha256Hex: string;
}
export interface V4SigEntry {
    algId: number;
    pubkey: Buffer;
    setupSignature: Buffer;
    uninstallerSignature: Buffer;
}
export interface SfxBuildInput {
    runtimeExePath: string;
    /** Optional .ico file embedded as the executable (and uninstaller) icon. */
    iconPath?: string | null;
    uiZipPath?: string | null;
    payloadPath: string;
    manifest: Record<string, unknown>;
    outputExePath: string;
    armor?: boolean;
    signingPrivateKeyPem?: string;
    /** Optional 64-char hex 32-byte FIPS 204 ML-DSA-65 private seed; when set alongside `signingPrivateKeyPem`, produces SFX V4 Hybrid. */
    mlDsa65SeedHex?: string;
    allowUnsignedLegacy?: boolean;
    verifyRuntimePin?: boolean;
}
export interface RuntimePinInspection {
    hasPinMarker: boolean;
    isPinned: boolean;
    requiresPinnedV3: boolean;
    pinnedPubkeyHex?: string;
    hasPqPin: boolean;
    requiresHybridV4: boolean;
    pinnedPqPubkeySha256Hex?: string;
}
export interface SfxBuildOutput {
    totalExeBytes: number;
    runtimeBytes: number;
    uiBytes: number;
    payloadBytes: number;
    manifestBytes: number;
    sigblockBytes: number;
    payloadSha256Hex: string;
    uiSha256Hex: string;
    manifestSha256Hex: string;
    runtimeSha256Hex: string;
    setupSha256Hex: string;
    formatVersion: 1 | 2 | 3 | 4;
    isV2Armored: boolean;
    isV3Signed: boolean;
    isV4HybridSigned: boolean;
    ed25519PubkeyHex?: string;
    mlDsa65PubkeySha256Hex?: string;
}
export interface SfxInspectionResult {
    hasFooter: boolean;
    formatVersion: 0 | 1 | 2 | 3 | 4;
    isV2Armored: boolean;
    isV3Signed: boolean;
    isV4HybridSigned: boolean;
    signatureValid?: boolean;
    ed25519SignatureValid?: boolean;
    mlDsa65SignatureValid?: boolean;
    runtimeDigestValid?: boolean;
    trailerValid?: boolean;
    ed25519PubkeyHex?: string;
    mlDsa65PubkeySha256Hex?: string;
    hasAuthenticodeTrailer: boolean;
    footerOffset: number;
    fileSizeBytes: number;
    runtimeSize: number;
    uiOffset: number;
    uiSize: number;
    payloadOffset: number;
    payloadSize: number;
    manifestOffset: number;
    manifestSize: number;
    sigblockOffset?: number;
    sigblockSize?: number;
    payloadSha256Hex: string;
    uiSha256Hex: string;
    manifestSha256Hex?: string;
    runtimeSha256Hex?: string;
}
export declare function generateEd25519Keypair(): Ed25519Keypair;
export declare function deriveMlDsa65FromSeedHex(seedHex: string): {
    seedBytes: Buffer;
    publicKey: Buffer;
    secretKey: Uint8Array;
    publicKeySha256Hex: string;
};
export declare function generateHybridKeypair(): HybridSigningKeypair;
export declare function extractRawEd25519PublicKey(privateKeyPem: string): Buffer;
export declare function buildRuntimePinRecord(pubkeyHex: string | null, requirePinnedV3: boolean, pqPubkeySha256Hex?: string | null, requireHybridV4?: boolean): Buffer;
export declare function stripExistingSfxFooter(buf: Buffer): Buffer;
export declare function inspectRuntimePinBuffer(buf: Buffer): RuntimePinInspection;
export declare function inspectRuntimePinnedPubkey(runtimeExePath: string): RuntimePinInspection;
export declare function verifyRuntimeBinaryPin(runtimeExePath: string, expectedPubkeyHex: string, expectedPqPubkeySha256Hex?: string): RuntimePinInspection;
export declare function transformArmorBytes(data: Buffer, payloadSha256: Buffer, uiSha256: Buffer, runtimeSize: bigint, sectionTag: number): Buffer;
export declare function transformArmorV3Bytes(data: Buffer, manifestSha256: Buffer, uiSha256: Buffer, runtimeSize: bigint, sectionTag: number): Buffer;
export declare function buildV3SigningMessage(params: {
    domain: Buffer;
    runtimeSize: bigint;
    runtimeSha256: Buffer;
    uiOffset: bigint;
    uiSize: bigint;
    uiSha256: Buffer;
    payloadOffset: bigint;
    payloadSize: bigint;
    payloadSha256: Buffer;
    manifestOffset: bigint;
    manifestSize: bigint;
    manifestSha256: Buffer;
}): Buffer;
export declare function encodeV4Sigblock(entries: V4SigEntry[]): Buffer;
export declare function parseV4Sigblock(buf: Buffer): V4SigEntry[];
export declare function buildV4SigningMessage(params: {
    domain: Buffer;
    runtimeSize: bigint;
    runtimeSha256: Buffer;
    uiOffset: bigint;
    uiSize: bigint;
    uiSha256: Buffer;
    payloadOffset: bigint;
    payloadSize: bigint;
    payloadSha256: Buffer;
    manifestOffset: bigint;
    manifestSize: bigint;
    manifestSha256: Buffer;
    sigblockOffset: bigint;
    sigblockSize: bigint;
    pubkeys: Array<{
        algId: number;
        pubkey: Buffer;
    }>;
}): Buffer;
export interface PeAuthenticodeLayout {
    checksumOffset: number;
    securityDirOffset: number;
    certTableOffset: number;
    certTableSize: number;
}
/**
 * Parses PE OptionalHeader `CheckSum` and `IMAGE_DIRECTORY_ENTRY_SECURITY` offsets within `runtimeSize`.
 * Returns `null` for non-PE synthetic test buffers.
 */
export declare function parsePeAuthenticodeLayout(buf: Buffer, runtimeSize: number): PeAuthenticodeLayout | null;
/**
 * Computes canonical SHA-256 over `[0..runtimeSize]`, zeroing PE Authenticode `CheckSum`
 * and `IMAGE_DIRECTORY_ENTRY_SECURITY` so post-build `signtool` signatures remain valid.
 */
export declare function computeCanonicalRuntimeSha256(buf: Buffer, runtimeSize: number): Buffer;
/**
 * Verifies any trailing bytes after `footerEnd` match PE `IMAGE_DIRECTORY_ENTRY_SECURITY`
 * (`WIN_CERTIFICATE`) cleanly without slack-space smuggling.
 */
export declare function verifyPeAuthenticodeTrailer(buf: Buffer, runtimeSize: number, footerEnd: number): boolean;
export declare function applyExecutableIcon(exe: Buffer, icoPath: string): Buffer;
export declare function buildSfxExecutable(input: SfxBuildInput): SfxBuildOutput;
/**
 * Inspects a built setup executable for V1/V2/V3/V4 TCI SFX footer, canonical bounds,
 * V3 Ed25519 / V4 Hybrid Ed25519 + ML-DSA-65 cryptographic signatures, and trailing Authenticode signatures.
 */
export declare function inspectSfxExecutable(exePath: string): SfxInspectionResult;
