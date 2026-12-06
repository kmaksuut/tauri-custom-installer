export declare const TCI_FOOTER_MAGIC: Buffer<ArrayBuffer>;
export declare const TCI_FOOTER_MAGIC_V2: Buffer<ArrayBuffer>;
export declare const TCI_FOOTER_MAGIC_V3: Buffer<ArrayBuffer>;
export declare const TCI_FOOTER_SIZE = 136;
export declare const TCI_FOOTER_SIZE_V3 = 360;
export declare const ARMOR_SECTION_UI = 1;
export declare const ARMOR_SECTION_MANIFEST = 2;
export declare const SFX_V3_DOMAIN_SETUP: Buffer<ArrayBuffer>;
export declare const SFX_V3_DOMAIN_UNINSTALLER: Buffer<ArrayBuffer>;
export interface Ed25519Keypair {
    publicKeyHex: string;
    privateKeyPem: string;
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
}
export interface SfxBuildOutput {
    totalExeBytes: number;
    runtimeBytes: number;
    uiBytes: number;
    payloadBytes: number;
    manifestBytes: number;
    payloadSha256Hex: string;
    uiSha256Hex: string;
    manifestSha256Hex: string;
    runtimeSha256Hex: string;
    setupSha256Hex: string;
    formatVersion: 1 | 2 | 3;
    isV2Armored: boolean;
    isV3Signed: boolean;
    ed25519PubkeyHex?: string;
}
export interface SfxInspectionResult {
    hasFooter: boolean;
    formatVersion: 0 | 1 | 2 | 3;
    isV2Armored: boolean;
    isV3Signed: boolean;
    signatureValid?: boolean;
    runtimeDigestValid?: boolean;
    ed25519PubkeyHex?: string;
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
    payloadSha256Hex: string;
    uiSha256Hex: string;
    manifestSha256Hex?: string;
    runtimeSha256Hex?: string;
}
export declare function generateEd25519Keypair(): Ed25519Keypair;
export declare function extractRawEd25519PublicKey(privateKeyPem: string): Buffer;
/**
 * Symmetric SHA-256 CTR-mode keystream transform matching Rust core `footer::transform_armor_bytes`.
 */
export declare function transformArmorBytes(data: Buffer, payloadSha256: Buffer, uiSha256: Buffer, runtimeSize: bigint, sectionTag: number): Buffer;
/**
 * Symmetric SHA-256 CTR-mode keystream transform matching Rust core `footer::transform_armor_v3_bytes`.
 */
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
/**
 * Replaces the main icon group of a PE executable with the icons from an .ico file.
 * The icon group ID/language already present in the stub (tauri-build uses 32512) is
 * preserved so the runtime can load it for the window/taskbar icon.
 */
export declare function applyExecutableIcon(exe: Buffer, icoPath: string): Buffer;
export declare function buildSfxExecutable(input: SfxBuildInput): SfxBuildOutput;
/**
 * Inspects a built setup executable for V1/V2/V3 TCI SFX footer, canonical bounds,
 * V3 Ed25519 cryptographic signature, and trailing Authenticode signatures.
 */
export declare function inspectSfxExecutable(exePath: string): SfxInspectionResult;
