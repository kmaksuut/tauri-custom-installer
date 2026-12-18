import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import * as ResEdit from 'resedit';

export const TCI_FOOTER_MAGIC = Buffer.from([
  0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
  0x56, 0x31, 0x00, 0x01, 0xfe, 0x20, 0x26, 0x00, // "V1\0\x01\xfe\x20\x26\0"
]);

export const TCI_FOOTER_MAGIC_V2 = Buffer.from([
  0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
  0x56, 0x32, 0x00, 0x02, 0xfe, 0x20, 0x26, 0x00, // "V2\0\x02\xfe\x20\x26\0"
]);

export const TCI_FOOTER_MAGIC_V3 = Buffer.from([
  0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
  0x56, 0x33, 0x00, 0x03, 0xfe, 0x20, 0x26, 0x00, // "V3\0\x03\xfe\x20\x26\0"
]);

export const TCI_FOOTER_MAGIC_V4 = Buffer.from([
  0x54, 0x43, 0x49, 0x5f, 0x53, 0x46, 0x58, 0x5f, // "TCI_SFX_"
  0x56, 0x34, 0x00, 0x04, 0xfe, 0x20, 0x26, 0x00, // "V4\0\x04\xfe\x20\x26\0"
]);

export const TCI_RUNTIME_PIN_MAGIC = Buffer.from([
  0x54, 0x43, 0x49, 0x5f, 0x52, 0x54, 0x50, 0x49, // "TCI_RTPI"
  0x4e, 0x5f, 0x56, 0x32, 0x00, 0x02, 0xfe, 0x26, // "N_V2\0\x02\xfe\x26"
]);

export const TCI_RUNTIME_PIN_END = Buffer.from([
  0x26, 0xfe, 0x02, 0x00, 0x45, 0x4e, 0x44, 0x5f, // "\x26\xfe\x02\0END_"
  0x54, 0x43, 0x49, 0x5f, 0x50, 0x49, 0x4e, 0x32, // "TCI_PIN2"
]);

export const TCI_RUNTIME_PIN_RECORD_SIZE = 97;

export const TCI_FOOTER_SIZE = 136;
export const TCI_FOOTER_SIZE_V3 = 360;
export const TCI_FOOTER_SIZE_V4 = 216;

export const TCI_SIGBLOCK_MAGIC = Buffer.from('TCI_SIG4', 'ascii');
export const MAX_SIGBLOCK_BYTES = 16 * 1024;
export const SIG_ALG_ED25519 = 1;
export const SIG_ALG_ML_DSA_65 = 2;
export const ED25519_PUBKEY_BYTES = 32;
export const ED25519_SIG_BYTES = 64;
export const ML_DSA_65_PUBKEY_BYTES = 1952;
export const ML_DSA_65_SIG_BYTES = 3309;

export const ARMOR_SECTION_UI = 1;
export const ARMOR_SECTION_MANIFEST = 2;

export const SFX_V3_DOMAIN_SETUP = Buffer.from('TCI_SFX_V3_SETUP', 'ascii');
export const SFX_V3_DOMAIN_UNINSTALLER = Buffer.from('TCI_SFX_V3_UNINST', 'ascii');
export const SFX_V4_DOMAIN_SETUP = Buffer.from('TCI_SFX_V4_SETUP', 'ascii');
export const SFX_V4_DOMAIN_UNINSTALLER = Buffer.from('TCI_SFX_V4_UNINST', 'ascii');

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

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

export function generateEd25519Keypair(): Ed25519Keypair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const rawPub = (publicKey as Buffer).subarray((publicKey as Buffer).length - 32);
  return {
    publicKeyHex: rawPub.toString('hex'),
    privateKeyPem: privateKey as string,
  };
}

export function deriveMlDsa65FromSeedHex(seedHex: string): {
  seedBytes: Buffer;
  publicKey: Buffer;
  secretKey: Uint8Array;
  publicKeySha256Hex: string;
} {
  const clean = seedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean) || /^0{64}$/.test(clean)) {
    throw new Error(
      'ML-DSA-65 private seed must be a non-zero 64-character hexadecimal string (32 bytes).'
    );
  }
  const seedBytes = Buffer.from(clean, 'hex');
  const kp = ml_dsa65.keygen(new Uint8Array(seedBytes));
  const publicKey = Buffer.from(kp.publicKey);
  const publicKeySha256Hex = crypto.createHash('sha256').update(publicKey).digest('hex');
  return {
    seedBytes,
    publicKey,
    secretKey: kp.secretKey,
    publicKeySha256Hex,
  };
}

export function generateHybridKeypair(): HybridSigningKeypair {
  const ed = generateEd25519Keypair();
  let seed = crypto.randomBytes(32);
  while (seed.every((b) => b === 0)) {
    seed = crypto.randomBytes(32);
  }
  const mlDsa65SeedHex = seed.toString('hex');
  const derived = deriveMlDsa65FromSeedHex(mlDsa65SeedHex);
  return {
    ...ed,
    mlDsa65SeedHex,
    mlDsa65PublicKeyBytes: derived.publicKey,
    mlDsa65PublicKeySha256Hex: derived.publicKeySha256Hex,
  };
}

export function extractRawEd25519PublicKey(privateKeyPem: string): Buffer {
  const pubKeyObj = crypto.createPublicKey(privateKeyPem);
  const spki = pubKeyObj.export({ type: 'spki', format: 'der' }) as Buffer;
  return spki.subarray(spki.length - 32);
}

export function buildRuntimePinRecord(
  pubkeyHex: string | null,
  requirePinnedV3: boolean,
  pqPubkeySha256Hex: string | null = null,
  requireHybridV4 = false
): Buffer {
  let edKeyBytes = Buffer.alloc(32, 0);
  let hasEdPubkey = false;
  if (pubkeyHex !== null) {
    const clean = pubkeyHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean) || /^0{64}$/.test(clean)) {
      throw new Error(
        'Expected a non-zero 64-character hexadecimal Ed25519 public key for runtime pin record.'
      );
    }
    edKeyBytes = Buffer.from(clean, 'hex');
    hasEdPubkey = true;
  }

  let pqShaBytes = Buffer.alloc(32, 0);
  let hasPqPin = false;
  if (pqPubkeySha256Hex !== null) {
    const cleanPq = pqPubkeySha256Hex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanPq) || /^0{64}$/.test(cleanPq)) {
      throw new Error(
        'Expected a non-zero 64-character hexadecimal ML-DSA-65 public key SHA-256 for runtime pin record.'
      );
    }
    if (!hasEdPubkey) {
      throw new Error(
        'Hybrid ML-DSA-65 runtime pinning requires an Ed25519 public key pin as well.'
      );
    }
    pqShaBytes = Buffer.from(cleanPq, 'hex');
    hasPqPin = true;
  }

  const effectiveHybrid = requireHybridV4 || hasPqPin;
  const effectivePinned = requirePinnedV3 || hasEdPubkey || effectiveHybrid;
  const flags =
    (hasEdPubkey ? 0x01 : 0x00) |
    (effectivePinned ? 0x02 : 0x00) |
    (hasPqPin ? 0x04 : 0x00) |
    (effectiveHybrid ? 0x08 : 0x00);

  return Buffer.concat([
    TCI_RUNTIME_PIN_MAGIC,
    Buffer.from([flags]),
    edKeyBytes,
    pqShaBytes,
    TCI_RUNTIME_PIN_END,
  ]);
}

export function stripExistingSfxFooter(buf: Buffer): Buffer {
  if (buf.length >= TCI_FOOTER_SIZE_V4) {
    const tailMagicV4 = buf.subarray(buf.length - 16);
    if (tailMagicV4.equals(TCI_FOOTER_MAGIC_V4)) {
      const prevFooter = buf.subarray(buf.length - TCI_FOOTER_SIZE_V4);
      const origRuntimeSize = Number(prevFooter.readBigUInt64LE(0));
      if (origRuntimeSize > 0 && origRuntimeSize <= buf.length - TCI_FOOTER_SIZE_V4) {
        return buf.subarray(0, origRuntimeSize);
      }
    }
  }
  if (buf.length >= TCI_FOOTER_SIZE_V3) {
    const tailMagicV3 = buf.subarray(buf.length - 16);
    if (tailMagicV3.equals(TCI_FOOTER_MAGIC_V3)) {
      const prevFooter = buf.subarray(buf.length - TCI_FOOTER_SIZE_V3);
      const origRuntimeSize = Number(prevFooter.readBigUInt64LE(0));
      if (origRuntimeSize > 0 && origRuntimeSize <= buf.length - TCI_FOOTER_SIZE_V3) {
        return buf.subarray(0, origRuntimeSize);
      }
    }
  }
  if (buf.length >= TCI_FOOTER_SIZE) {
    const tailMagic = buf.subarray(buf.length - 16);
    if (tailMagic.equals(TCI_FOOTER_MAGIC) || tailMagic.equals(TCI_FOOTER_MAGIC_V2)) {
      const prevFooter = buf.subarray(buf.length - TCI_FOOTER_SIZE);
      const origRuntimeSize = Number(prevFooter.readBigUInt64LE(0));
      if (origRuntimeSize > 0 && origRuntimeSize <= buf.length - TCI_FOOTER_SIZE) {
        return buf.subarray(0, origRuntimeSize);
      }
    }
  }
  return buf;
}

export function inspectRuntimePinBuffer(buf: Buffer): RuntimePinInspection {
  const bare = stripExistingSfxFooter(buf);
  let matchedFlags: number | null = null;
  let matchedEdKey: Buffer | null = null;
  let matchedPqSha: Buffer | null = null;

  let searchFrom = 0;
  while (searchFrom <= bare.length - TCI_RUNTIME_PIN_RECORD_SIZE) {
    const idx = bare.indexOf(TCI_RUNTIME_PIN_MAGIC, searchFrom);
    if (idx === -1 || idx + TCI_RUNTIME_PIN_RECORD_SIZE > bare.length) {
      break;
    }
    const endSlice = bare.subarray(idx + 81, idx + TCI_RUNTIME_PIN_RECORD_SIZE);
    if (endSlice.equals(TCI_RUNTIME_PIN_END)) {
      const flags = bare[idx + 16];
      const edKey = Buffer.from(bare.subarray(idx + 17, idx + 49));
      const pqSha = Buffer.from(bare.subarray(idx + 49, idx + 81));
      if (matchedFlags !== null && matchedEdKey !== null && matchedPqSha !== null) {
        if (
          matchedFlags !== flags ||
          !matchedEdKey.equals(edKey) ||
          !matchedPqSha.equals(pqSha)
        ) {
          throw new Error(
            'SECURITY: Runtime binary contains conflicting TCI_RUNTIME_PIN_RECORD entries.'
          );
        }
      } else {
        matchedFlags = flags;
        matchedEdKey = edKey;
        matchedPqSha = pqSha;
      }
    }
    searchFrom = idx + 1;
  }

  if (matchedFlags === null || matchedEdKey === null || matchedPqSha === null) {
    return {
      hasPinMarker: false,
      isPinned: false,
      requiresPinnedV3: false,
      hasPqPin: false,
      requiresHybridV4: false,
    };
  }

  const isPinned = (matchedFlags & 0x01) !== 0 && !matchedEdKey.every((b) => b === 0);
  const requiresPinnedV3 = (matchedFlags & 0x02) !== 0;
  const hasPqPin = (matchedFlags & 0x04) !== 0 && !matchedPqSha.every((b) => b === 0);
  const requiresHybridV4 = (matchedFlags & 0x08) !== 0;

  return {
    hasPinMarker: true,
    isPinned,
    requiresPinnedV3,
    pinnedPubkeyHex: isPinned ? matchedEdKey.toString('hex') : undefined,
    hasPqPin,
    requiresHybridV4,
    pinnedPqPubkeySha256Hex: hasPqPin ? matchedPqSha.toString('hex') : undefined,
  };
}

export function inspectRuntimePinnedPubkey(runtimeExePath: string): RuntimePinInspection {
  const buf = fs.readFileSync(runtimeExePath);
  return inspectRuntimePinBuffer(buf);
}

export function verifyRuntimeBinaryPin(
  runtimeExePath: string,
  expectedPubkeyHex: string,
  expectedPqPubkeySha256Hex?: string
): RuntimePinInspection {
  const normalizedExpected = expectedPubkeyHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedExpected) || /^0{64}$/.test(normalizedExpected)) {
    throw new Error(
      `SECURITY: Invalid expected Ed25519 public key hex '${expectedPubkeyHex}'.`
    );
  }

  const normalizedExpectedPq = expectedPqPubkeySha256Hex?.trim().toLowerCase();
  if (normalizedExpectedPq) {
    if (!/^[0-9a-f]{64}$/.test(normalizedExpectedPq) || /^0{64}$/.test(normalizedExpectedPq)) {
      throw new Error(
        `SECURITY: Invalid expected ML-DSA-65 public key SHA-256 '${expectedPqPubkeySha256Hex}'.`
      );
    }
  }

  const info = inspectRuntimePinnedPubkey(runtimeExePath);
  if (!info.hasPinMarker) {
    throw new Error(
      `SECURITY: Runtime binary '${runtimeExePath}' is missing an embedded TCI publisher pin marker. Recompile it with TCI_TRUSTED_PUBKEY_HEX=${normalizedExpected} and TCI_REQUIRE_PINNED_V3=1.`
    );
  }
  if (!info.isPinned || !info.pinnedPubkeyHex) {
    throw new Error(
      `SECURITY: Runtime binary '${runtimeExePath}' is unpinned. Recompile it with TCI_TRUSTED_PUBKEY_HEX=${normalizedExpected} and TCI_REQUIRE_PINNED_V3=1.`
    );
  }
  if (!info.requiresPinnedV3) {
    throw new Error(
      `SECURITY: Runtime binary '${runtimeExePath}' does not enforce pinned SFX V3/V4 verification.`
    );
  }
  if (info.pinnedPubkeyHex !== normalizedExpected) {
    throw new Error(
      `SECURITY: Runtime binary '${runtimeExePath}' is pinned to Ed25519 key ${info.pinnedPubkeyHex}, expected ${normalizedExpected}.`
    );
  }

  if (normalizedExpectedPq) {
    if (!info.hasPqPin || !info.requiresHybridV4 || !info.pinnedPqPubkeySha256Hex) {
      throw new Error(
        `SECURITY: Runtime binary '${runtimeExePath}' is not hybrid-pinned for SFX V4 (missing TCI_TRUSTED_PQ_PUBKEY_SHA256 / TCI_REQUIRE_HYBRID=1).`
      );
    }
    if (info.pinnedPqPubkeySha256Hex !== normalizedExpectedPq) {
      throw new Error(
        `SECURITY: Runtime binary '${runtimeExePath}' is pinned to ML-DSA-65 pubkey SHA-256 ${info.pinnedPqPubkeySha256Hex}, expected ${normalizedExpectedPq}.`
      );
    }
  } else if (info.requiresHybridV4) {
    throw new Error(
      `SECURITY: Runtime binary '${runtimeExePath}' requires hybrid SFX V4 (TCI_REQUIRE_HYBRID=1), but no ML-DSA-65 signing seed was configured for this build.`
    );
  }

  return info;
}

export function transformArmorBytes(
  data: Buffer,
  payloadSha256: Buffer,
  uiSha256: Buffer,
  runtimeSize: bigint,
  sectionTag: number
): Buffer {
  const out = Buffer.from(data);
  const runtimeLe = Buffer.alloc(8);
  runtimeLe.writeBigUInt64LE(runtimeSize, 0);
  const tagBuf = Buffer.from([sectionTag]);
  const domain = Buffer.from('TCI_ARMOR_V2', 'ascii');
  const counterLe = Buffer.alloc(8);

  let blockIdx = 0n;
  for (let offset = 0; offset < out.length; offset += 32) {
    counterLe.writeBigUInt64LE(blockIdx, 0);
    const keystream = crypto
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

export function transformArmorV3Bytes(
  data: Buffer,
  manifestSha256: Buffer,
  uiSha256: Buffer,
  runtimeSize: bigint,
  sectionTag: number
): Buffer {
  const out = Buffer.from(data);
  const runtimeLe = Buffer.alloc(8);
  runtimeLe.writeBigUInt64LE(runtimeSize, 0);
  const tagBuf = Buffer.from([sectionTag]);
  const domain = Buffer.from('TCI_ARMOR_V3', 'ascii');
  const counterLe = Buffer.alloc(8);

  let blockIdx = 0n;
  for (let offset = 0; offset < out.length; offset += 32) {
    counterLe.writeBigUInt64LE(blockIdx, 0);
    const keystream = crypto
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

export function buildV3SigningMessage(params: {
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
}): Buffer {
  const u64Buf = (v: bigint) => {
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

export function encodeV4Sigblock(entries: V4SigEntry[]): Buffer {
  if (entries.length !== 2) {
    throw new Error('SFX V4 hybrid sigblock requires exactly 2 entries (Ed25519 + ML-DSA-65).');
  }
  const chunks: Buffer[] = [TCI_SIGBLOCK_MAGIC];
  const countBuf = Buffer.alloc(2);
  countBuf.writeUInt16LE(entries.length, 0);
  chunks.push(countBuf);

  let prevAlg = 0;
  for (const entry of entries) {
    if (entry.algId <= prevAlg) {
      throw new Error('SFX V4 sigblock entries must be sorted in strictly ascending algId order.');
    }
    prevAlg = entry.algId;
    const expected =
      entry.algId === SIG_ALG_ED25519
        ? { pk: ED25519_PUBKEY_BYTES, sig: ED25519_SIG_BYTES }
        : entry.algId === SIG_ALG_ML_DSA_65
          ? { pk: ML_DSA_65_PUBKEY_BYTES, sig: ML_DSA_65_SIG_BYTES }
          : null;
    if (!expected) {
      throw new Error(`Unsupported SFX V4 signature algId: ${entry.algId}`);
    }
    if (
      entry.pubkey.length !== expected.pk ||
      entry.setupSignature.length !== expected.sig ||
      entry.uninstallerSignature.length !== expected.sig
    ) {
      throw new Error(`Invalid key/signature byte lengths for SFX V4 algId ${entry.algId}.`);
    }
    const hdr = Buffer.alloc(7);
    hdr.writeUInt8(entry.algId, 0);
    hdr.writeUInt16LE(entry.pubkey.length, 1);
    hdr.writeUInt16LE(entry.setupSignature.length, 3);
    hdr.writeUInt16LE(entry.uninstallerSignature.length, 5);
    chunks.push(hdr, entry.pubkey, entry.setupSignature, entry.uninstallerSignature);
  }

  const out = Buffer.concat(chunks);
  if (out.length > MAX_SIGBLOCK_BYTES) {
    throw new Error('SFX V4 sigblock exceeds 16 KB maximum size.');
  }
  return out;
}

export function parseV4Sigblock(buf: Buffer): V4SigEntry[] {
  if (buf.length < 10 || buf.length > MAX_SIGBLOCK_BYTES) {
    throw new Error('SECURITY: SFX V4 sigblock size is out of allowed bounds.');
  }
  if (!buf.subarray(0, 8).equals(TCI_SIGBLOCK_MAGIC)) {
    throw new Error('SECURITY: Invalid SFX V4 sigblock magic header.');
  }
  const entryCount = buf.readUInt16LE(8);
  if (entryCount !== 2) {
    throw new Error(`SECURITY: SFX V4 sigblock requires 2 entries, found ${entryCount}.`);
  }

  let cursor = 10;
  let prevAlg = 0;
  const entries: V4SigEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 7 > buf.length) {
      throw new Error('SECURITY: Truncated SFX V4 sigblock entry header.');
    }
    const algId = buf.readUInt8(cursor);
    if (algId <= prevAlg) {
      throw new Error('SECURITY: Non-canonical or duplicate algId in SFX V4 sigblock.');
    }
    prevAlg = algId;

    const pkLen = buf.readUInt16LE(cursor + 1);
    const setupLen = buf.readUInt16LE(cursor + 3);
    const uninstLen = buf.readUInt16LE(cursor + 5);

    const expected =
      algId === SIG_ALG_ED25519
        ? { pk: ED25519_PUBKEY_BYTES, sig: ED25519_SIG_BYTES }
        : algId === SIG_ALG_ML_DSA_65
          ? { pk: ML_DSA_65_PUBKEY_BYTES, sig: ML_DSA_65_SIG_BYTES }
          : null;
    if (!expected || pkLen !== expected.pk || setupLen !== expected.sig || uninstLen !== expected.sig) {
      throw new Error(`SECURITY: Invalid key/signature sizes for algId ${algId} in SFX V4 sigblock.`);
    }

    cursor += 7;
    const end = cursor + pkLen + setupLen + uninstLen;
    if (end > buf.length) {
      throw new Error('SECURITY: Truncated SFX V4 sigblock entry payload.');
    }

    entries.push({
      algId,
      pubkey: Buffer.from(buf.subarray(cursor, cursor + pkLen)),
      setupSignature: Buffer.from(buf.subarray(cursor + pkLen, cursor + pkLen + setupLen)),
      uninstallerSignature: Buffer.from(buf.subarray(cursor + pkLen + setupLen, end)),
    });
    cursor = end;
  }

  if (cursor !== buf.length) {
    throw new Error('SECURITY: Trailing unparsed bytes in SFX V4 sigblock.');
  }
  if (entries[0].algId !== SIG_ALG_ED25519 || entries[1].algId !== SIG_ALG_ML_DSA_65) {
    throw new Error('SECURITY: Missing required hybrid Ed25519 + ML-DSA-65 entries.');
  }
  return entries;
}

export function buildV4SigningMessage(params: {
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
  pubkeys: Array<{ algId: number; pubkey: Buffer }>;
}): Buffer {
  const u64Buf = (v: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(v, 0);
    return b;
  };
  const countBuf = Buffer.alloc(2);
  countBuf.writeUInt16LE(params.pubkeys.length, 0);

  const pkChunks: Buffer[] = [countBuf];
  for (const item of params.pubkeys) {
    const h = Buffer.alloc(3);
    h.writeUInt8(item.algId, 0);
    h.writeUInt16LE(item.pubkey.length, 1);
    pkChunks.push(h, item.pubkey);
  }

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
    u64Buf(params.sigblockOffset),
    u64Buf(params.sigblockSize),
    ...pkChunks,
  ]);
}

function validateCanonicalLayout(
  runtimeSize: number,
  uiOffset: number,
  uiSize: number,
  payloadOffset: number,
  payloadSize: number,
  manifestOffset: number,
  manifestSize: number,
  footerStart: number,
  sigblockOffset?: number,
  sigblockSize?: number
): boolean {
  if (runtimeSize <= 0 || runtimeSize > footerStart) return false;
  if (uiOffset !== runtimeSize) return false;
  if (payloadOffset !== uiOffset + uiSize) return false;
  if (manifestOffset !== payloadOffset + payloadSize) return false;
  if (sigblockOffset !== undefined && sigblockSize !== undefined) {
    if (sigblockSize <= 0 || sigblockSize > MAX_SIGBLOCK_BYTES) return false;
    if (sigblockOffset !== manifestOffset + manifestSize) return false;
    if (sigblockOffset + sigblockSize !== footerStart) return false;
    return true;
  }
  return manifestOffset + manifestSize === footerStart;
}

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
export function parsePeAuthenticodeLayout(
  buf: Buffer,
  runtimeSize: number
): PeAuthenticodeLayout | null {
  if (buf.length < 64 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    return null;
  }
  const eLfanew = buf.readUInt32LE(60);
  if (eLfanew + 24 > buf.length || eLfanew + 24 > runtimeSize) {
    return null;
  }
  if (
    buf[eLfanew] !== 0x50 ||
    buf[eLfanew + 1] !== 0x45 ||
    buf[eLfanew + 2] !== 0x00 ||
    buf[eLfanew + 3] !== 0x00
  ) {
    return null;
  }

  const coffStart = eLfanew + 4;
  const sizeOfOptionalHeader = buf.readUInt16LE(coffStart + 16);
  const optOffset = coffStart + 20;
  if (optOffset + 2 > buf.length) {
    return null;
  }
  const magic = buf.readUInt16LE(optOffset);
  const numRvaRel = magic === 0x010b ? 92 : magic === 0x020b ? 108 : -1;
  const secDirRel = magic === 0x010b ? 128 : magic === 0x020b ? 144 : -1;
  if (numRvaRel < 0 || secDirRel < 0 || sizeOfOptionalHeader < secDirRel + 8) {
    return null;
  }

  const checksumOffset = optOffset + 64;
  const numRvaOffset = optOffset + numRvaRel;
  const securityDirOffset = optOffset + secDirRel;
  if (securityDirOffset + 8 > runtimeSize || securityDirOffset + 8 > buf.length) {
    return null;
  }

  const numRva = buf.readUInt32LE(numRvaOffset);
  if (numRva <= 4) {
    return null;
  }

  const certTableOffset = buf.readUInt32LE(securityDirOffset);
  const certTableSize = buf.readUInt32LE(securityDirOffset + 4);
  return {
    checksumOffset,
    securityDirOffset,
    certTableOffset,
    certTableSize,
  };
}

/**
 * Computes canonical SHA-256 over `[0..runtimeSize]`, zeroing PE Authenticode `CheckSum`
 * and `IMAGE_DIRECTORY_ENTRY_SECURITY` so post-build `signtool` signatures remain valid.
 */
export function computeCanonicalRuntimeSha256(buf: Buffer, runtimeSize: number): Buffer {
  const layout = parsePeAuthenticodeLayout(buf, runtimeSize);
  const slice = buf.subarray(0, runtimeSize);
  if (!layout) {
    return crypto.createHash('sha256').update(slice).digest();
  }
  const copy = Buffer.from(slice);
  copy.fill(0, layout.checksumOffset, layout.checksumOffset + 4);
  copy.fill(0, layout.securityDirOffset, layout.securityDirOffset + 8);
  return crypto.createHash('sha256').update(copy).digest();
}

/**
 * Verifies any trailing bytes after `footerEnd` match PE `IMAGE_DIRECTORY_ENTRY_SECURITY`
 * (`WIN_CERTIFICATE`) cleanly without slack-space smuggling.
 */
export function verifyPeAuthenticodeTrailer(
  buf: Buffer,
  runtimeSize: number,
  footerEnd: number
): boolean {
  if (buf.length < footerEnd) return false;
  const layout = parsePeAuthenticodeLayout(buf, runtimeSize);
  if (!layout) {
    return true;
  }
  if (buf.length === footerEnd) {
    return layout.certTableOffset === 0 && layout.certTableSize === 0;
  }
  if (layout.certTableOffset === 0 || layout.certTableSize < 8) {
    return false;
  }
  if (layout.certTableOffset < footerEnd || layout.certTableOffset > footerEnd + 7) {
    return false;
  }
  for (let i = footerEnd; i < layout.certTableOffset; i++) {
    if (buf[i] !== 0) return false;
  }
  if (layout.certTableOffset + layout.certTableSize !== buf.length) {
    return false;
  }
  const dwLength = buf.readUInt32LE(layout.certTableOffset);
  return dwLength >= 8 && dwLength <= layout.certTableSize;
}

export function applyExecutableIcon(exe: Buffer, icoPath: string): Buffer {
  const ntExe = ResEdit.NtExecutable.from(exe, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(ntExe);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length > 0 ? groups[0].id : 32512;
  const lang = groups.length > 0 ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    groupId,
    lang,
    iconFile.icons.map((i) => i.data)
  );
  res.outputResource(ntExe);
  return Buffer.from(ntExe.generate());
}

export function buildSfxExecutable(input: SfxBuildInput): SfxBuildOutput {
  const hasEdKey = Boolean(input.signingPrivateKeyPem && input.signingPrivateKeyPem.trim().length > 0);
  const hasPqSeed = Boolean(input.mlDsa65SeedHex && input.mlDsa65SeedHex.trim().length > 0);

  if (hasPqSeed && !hasEdKey) {
    throw new Error(
      'SECURITY: SFX V4 hybrid signing requires both signingPrivateKeyPem (Ed25519) and mlDsa65SeedHex (ML-DSA-65).'
    );
  }
  const useV4 = hasEdKey && hasPqSeed;
  const useV3 = hasEdKey && !hasPqSeed;

  if (!useV4 && !useV3 && !input.allowUnsignedLegacy) {
    throw new Error(
      'SECURITY: Refusing to build unsigned SFX V1/V2 executable. Provide an Ed25519 signingPrivateKeyPem for SFX V3 (or add mlDsa65SeedHex for SFX V4 Hybrid).'
    );
  }

  const derivedPq = useV4 && input.mlDsa65SeedHex ? deriveMlDsa65FromSeedHex(input.mlDsa65SeedHex) : null;

  if (input.verifyRuntimePin && hasEdKey && input.signingPrivateKeyPem) {
    const expectedPubkeyHex = extractRawEd25519PublicKey(input.signingPrivateKeyPem)
      .toString('hex')
      .toLowerCase();
    verifyRuntimeBinaryPin(
      input.runtimeExePath,
      expectedPubkeyHex,
      derivedPq?.publicKeySha256Hex
    );
  }

  let runtimeBuf: Buffer = stripExistingSfxFooter(fs.readFileSync(input.runtimeExePath));

  if (input.iconPath && fs.existsSync(input.iconPath)) {
    try {
      runtimeBuf = applyExecutableIcon(runtimeBuf, input.iconPath);
    } catch (err) {
      console.warn(`  ⚠ Could not embed icon into setup executable: ${(err as Error).message}`);
    }
  }

  const plaintextUiBuf =
    input.uiZipPath && fs.existsSync(input.uiZipPath)
      ? fs.readFileSync(input.uiZipPath)
      : Buffer.alloc(0);

  const payloadBuf = fs.readFileSync(input.payloadPath);
  const runtimeSha256 = computeCanonicalRuntimeSha256(runtimeBuf, runtimeBuf.length);
  const payloadSha256 = crypto.createHash('sha256').update(payloadBuf).digest();
  const uiSha256 =
    plaintextUiBuf.length > 0
      ? crypto.createHash('sha256').update(plaintextUiBuf).digest()
      : Buffer.alloc(32, 0);

  const enrichedManifest = {
    ...input.manifest,
    payloadSha256: payloadSha256.toString('hex'),
  };
  const plaintextManifestBuf = Buffer.from(JSON.stringify(enrichedManifest), 'utf8');
  const manifestSha256 = crypto.createHash('sha256').update(plaintextManifestBuf).digest();

  const runtimeSize = BigInt(runtimeBuf.length);
  const useV3Armor = useV3 || useV4;
  const useArmor = useV3Armor || input.armor !== false;

  const writtenUiBuf =
    plaintextUiBuf.length > 0 && useArmor
      ? useV3Armor
        ? transformArmorV3Bytes(plaintextUiBuf, manifestSha256, uiSha256, runtimeSize, ARMOR_SECTION_UI)
        : transformArmorBytes(plaintextUiBuf, payloadSha256, uiSha256, runtimeSize, ARMOR_SECTION_UI)
      : plaintextUiBuf;

  const writtenManifestBuf = useArmor
    ? useV3Armor
      ? transformArmorV3Bytes(
          plaintextManifestBuf,
          manifestSha256,
          uiSha256,
          runtimeSize,
          ARMOR_SECTION_MANIFEST
        )
      : transformArmorBytes(
          plaintextManifestBuf,
          payloadSha256,
          uiSha256,
          runtimeSize,
          ARMOR_SECTION_MANIFEST
        )
    : plaintextManifestBuf;

  const uiOffset = runtimeSize;
  const uiSize = BigInt(writtenUiBuf.length);
  const payloadOffset = uiOffset + uiSize;
  const payloadSize = BigInt(payloadBuf.length);
  const manifestOffset = payloadOffset + payloadSize;
  const manifestSize = BigInt(writtenManifestBuf.length);

  let sigblockBuf: Buffer = Buffer.alloc(0);
  let footer: Buffer;
  let ed25519PubkeyHex: string | undefined;
  let mlDsa65PubkeySha256Hex: string | undefined;

  if (useV4 && input.signingPrivateKeyPem && derivedPq) {
    const rawEdPubkey = extractRawEd25519PublicKey(input.signingPrivateKeyPem);
    ed25519PubkeyHex = rawEdPubkey.toString('hex');
    mlDsa65PubkeySha256Hex = derivedPq.publicKeySha256Hex;

    // Exact V4 hybrid sigblock size: 10 + (7 + 32 + 64 + 64) + (7 + 1952 + 3309 + 3309) = 8754 bytes
    const exactSigblockSize = BigInt(
      10 +
        (7 + ED25519_PUBKEY_BYTES + 2 * ED25519_SIG_BYTES) +
        (7 + ML_DSA_65_PUBKEY_BYTES + 2 * ML_DSA_65_SIG_BYTES)
    );
    const sigblockOffset = manifestOffset + manifestSize;
    const pubkeyList = [
      { algId: SIG_ALG_ED25519, pubkey: rawEdPubkey },
      { algId: SIG_ALG_ML_DSA_65, pubkey: derivedPq.publicKey },
    ];

    const setupMsg = buildV4SigningMessage({
      domain: SFX_V4_DOMAIN_SETUP,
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
      sigblockOffset,
      sigblockSize: exactSigblockSize,
      pubkeys: pubkeyList,
    });

    const strippedManifestOffset = uiOffset + uiSize;
    const strippedSigblockOffset = strippedManifestOffset + manifestSize;
    const uninstMsg = buildV4SigningMessage({
      domain: SFX_V4_DOMAIN_UNINSTALLER,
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
      sigblockOffset: strippedSigblockOffset,
      sigblockSize: exactSigblockSize,
      pubkeys: pubkeyList,
    });

    const edSetupSig = crypto.sign(null, setupMsg, input.signingPrivateKeyPem);
    const edUninstSig = crypto.sign(null, uninstMsg, input.signingPrivateKeyPem);
    const pqSetupSig = Buffer.from(ml_dsa65.sign(new Uint8Array(setupMsg), derivedPq.secretKey));
    const pqUninstSig = Buffer.from(ml_dsa65.sign(new Uint8Array(uninstMsg), derivedPq.secretKey));

    sigblockBuf = encodeV4Sigblock([
      {
        algId: SIG_ALG_ED25519,
        pubkey: rawEdPubkey,
        setupSignature: edSetupSig,
        uninstallerSignature: edUninstSig,
      },
      {
        algId: SIG_ALG_ML_DSA_65,
        pubkey: derivedPq.publicKey,
        setupSignature: pqSetupSig,
        uninstallerSignature: pqUninstSig,
      },
    ]);

    footer = Buffer.alloc(TCI_FOOTER_SIZE_V4, 0);
    footer.writeBigUInt64LE(runtimeSize, 0);
    footer.writeBigUInt64LE(uiOffset, 8);
    footer.writeBigUInt64LE(uiSize, 16);
    footer.writeBigUInt64LE(payloadOffset, 24);
    footer.writeBigUInt64LE(payloadSize, 32);
    footer.writeBigUInt64LE(manifestOffset, 40);
    footer.writeBigUInt64LE(manifestSize, 48);
    footer.writeBigUInt64LE(sigblockOffset, 56);
    footer.writeBigUInt64LE(BigInt(sigblockBuf.length), 64);
    payloadSha256.copy(footer, 72);
    uiSha256.copy(footer, 104);
    manifestSha256.copy(footer, 136);
    runtimeSha256.copy(footer, 168);
    TCI_FOOTER_MAGIC_V4.copy(footer, 200);
  } else if (useV3 && input.signingPrivateKeyPem) {
    const rawPubkey = extractRawEd25519PublicKey(input.signingPrivateKeyPem);
    ed25519PubkeyHex = rawPubkey.toString('hex');

    const setupMsg = buildV3SigningMessage({
      domain: SFX_V3_DOMAIN_SETUP,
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
    const setupSig = crypto.sign(null, setupMsg, input.signingPrivateKeyPem);

    const strippedManifestOffset = uiOffset + uiSize;
    const uninstMsg = buildV3SigningMessage({
      domain: SFX_V3_DOMAIN_UNINSTALLER,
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
    const uninstSig = crypto.sign(null, uninstMsg, input.signingPrivateKeyPem);

    footer = Buffer.alloc(TCI_FOOTER_SIZE_V3, 0);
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
    TCI_FOOTER_MAGIC_V3.copy(footer, 344);
  } else {
    footer = Buffer.alloc(TCI_FOOTER_SIZE, 0);
    footer.writeBigUInt64LE(runtimeSize, 0);
    footer.writeBigUInt64LE(uiOffset, 8);
    footer.writeBigUInt64LE(uiSize, 16);
    footer.writeBigUInt64LE(payloadOffset, 24);
    footer.writeBigUInt64LE(payloadSize, 32);
    footer.writeBigUInt64LE(manifestOffset, 40);
    footer.writeBigUInt64LE(manifestSize, 48);
    payloadSha256.copy(footer, 56);
    uiSha256.copy(footer, 88);
    (useArmor ? TCI_FOOTER_MAGIC_V2 : TCI_FOOTER_MAGIC).copy(footer, 120);
  }

  fs.mkdirSync(path.dirname(input.outputExePath), { recursive: true });
  const finalBuf = Buffer.concat([
    runtimeBuf,
    writtenUiBuf,
    payloadBuf,
    writtenManifestBuf,
    sigblockBuf,
    footer,
  ]);
  fs.writeFileSync(input.outputExePath, finalBuf);

  const setupSha256Hex = crypto.createHash('sha256').update(finalBuf).digest('hex');

  return {
    totalExeBytes: finalBuf.length,
    runtimeBytes: runtimeBuf.length,
    uiBytes: writtenUiBuf.length,
    payloadBytes: payloadBuf.length,
    manifestBytes: writtenManifestBuf.length,
    sigblockBytes: sigblockBuf.length,
    payloadSha256Hex: payloadSha256.toString('hex'),
    uiSha256Hex: uiSha256.toString('hex'),
    manifestSha256Hex: manifestSha256.toString('hex'),
    runtimeSha256Hex: runtimeSha256.toString('hex'),
    setupSha256Hex,
    formatVersion: useV4 ? 4 : useV3 ? 3 : useArmor ? 2 : 1,
    isV2Armored: useArmor,
    isV3Signed: useV3 || useV4,
    isV4HybridSigned: useV4,
    ed25519PubkeyHex,
    mlDsa65PubkeySha256Hex,
  };
}

/**
 * Inspects a built setup executable for V1/V2/V3/V4 TCI SFX footer, canonical bounds,
 * V3 Ed25519 / V4 Hybrid Ed25519 + ML-DSA-65 cryptographic signatures, and trailing Authenticode signatures.
 */
export function inspectSfxExecutable(exePath: string): SfxInspectionResult {
  const buf = fs.readFileSync(exePath);
  const fileSizeBytes = buf.length;
  const empty: SfxInspectionResult = {
    hasFooter: false,
    formatVersion: 0,
    isV2Armored: false,
    isV3Signed: false,
    isV4HybridSigned: false,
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

  if (fileSizeBytes < TCI_FOOTER_SIZE) {
    return empty;
  }

  const scanStart = Math.max(0, fileSizeBytes - 131072);
  for (let end = fileSizeBytes; end >= scanStart + TCI_FOOTER_SIZE; end--) {
    const magic = buf.subarray(end - 16, end);
    const isV4 = end >= TCI_FOOTER_SIZE_V4 && magic.equals(TCI_FOOTER_MAGIC_V4);
    const isV3 = end >= TCI_FOOTER_SIZE_V3 && magic.equals(TCI_FOOTER_MAGIC_V3);
    const isV2 = magic.equals(TCI_FOOTER_MAGIC_V2);
    const isV1 = magic.equals(TCI_FOOTER_MAGIC);
    if (!isV4 && !isV3 && !isV2 && !isV1) continue;

    const footerSize = isV4 ? TCI_FOOTER_SIZE_V4 : isV3 ? TCI_FOOTER_SIZE_V3 : TCI_FOOTER_SIZE;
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

    if (isV4) {
      const sigblockOffsetBig = footerSlice.readBigUInt64LE(56);
      const sigblockSizeBig = footerSlice.readBigUInt64LE(64);
      const sigblockOffset = Number(sigblockOffsetBig);
      const sigblockSize = Number(sigblockSizeBig);

      if (
        !validateCanonicalLayout(
          runtimeSize,
          uiOffset,
          uiSize,
          payloadOffset,
          payloadSize,
          manifestOffset,
          manifestSize,
          footerStart,
          sigblockOffset,
          sigblockSize
        )
      ) {
        continue;
      }

      const payloadSha256 = footerSlice.subarray(72, 104);
      const uiSha256 = footerSlice.subarray(104, 136);
      const manifestSha256 = footerSlice.subarray(136, 168);
      const runtimeSha256 = footerSlice.subarray(168, 200);

      const actualRuntimeDigest = computeCanonicalRuntimeSha256(buf, runtimeSize);
      const runtimeDigestValid = actualRuntimeDigest.equals(runtimeSha256);
      const trailerValid = verifyPeAuthenticodeTrailer(buf, runtimeSize, end);

      let ed25519SignatureValid = false;
      let mlDsa65SignatureValid = false;
      let ed25519PubkeyHex: string | undefined;
      let mlDsa65PubkeySha256Hex: string | undefined;

      try {
        const sigblockBuf = buf.subarray(sigblockOffset, sigblockOffset + sigblockSize);
        const entries = parseV4Sigblock(sigblockBuf);
        const edEntry = entries[0];
        const pqEntry = entries[1];

        ed25519PubkeyHex = edEntry.pubkey.toString('hex');
        mlDsa65PubkeySha256Hex = crypto
          .createHash('sha256')
          .update(pqEntry.pubkey)
          .digest('hex');

        const isSetup = payloadSize > 0;
        const msg = buildV4SigningMessage({
          domain: isSetup ? SFX_V4_DOMAIN_SETUP : SFX_V4_DOMAIN_UNINSTALLER,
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
          sigblockOffset: sigblockOffsetBig,
          sigblockSize: sigblockSizeBig,
          pubkeys: [
            { algId: SIG_ALG_ED25519, pubkey: edEntry.pubkey },
            { algId: SIG_ALG_ML_DSA_65, pubkey: pqEntry.pubkey },
          ],
        });

        const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, edEntry.pubkey]);
        const pubKeyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
        ed25519SignatureValid = crypto.verify(
          null,
          msg,
          pubKeyObj,
          isSetup ? edEntry.setupSignature : edEntry.uninstallerSignature
        );

        const pqSig = isSetup ? pqEntry.setupSignature : pqEntry.uninstallerSignature;
        mlDsa65SignatureValid = ml_dsa65.verify(
          new Uint8Array(pqSig),
          new Uint8Array(msg),
          new Uint8Array(pqEntry.pubkey)
        );
      } catch {
        ed25519SignatureValid = false;
        mlDsa65SignatureValid = false;
      }

      const signatureValid =
        runtimeDigestValid && trailerValid && ed25519SignatureValid && mlDsa65SignatureValid;

      return {
        hasFooter: true,
        formatVersion: 4,
        isV2Armored: true,
        isV3Signed: true,
        isV4HybridSigned: true,
        signatureValid,
        ed25519SignatureValid,
        mlDsa65SignatureValid,
        runtimeDigestValid,
        trailerValid,
        ed25519PubkeyHex,
        mlDsa65PubkeySha256Hex,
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
        sigblockOffset,
        sigblockSize,
        payloadSha256Hex: payloadSha256.toString('hex'),
        uiSha256Hex: uiSha256.toString('hex'),
        manifestSha256Hex: manifestSha256.toString('hex'),
        runtimeSha256Hex: runtimeSha256.toString('hex'),
      };
    }

    if (
      !validateCanonicalLayout(
        runtimeSize,
        uiOffset,
        uiSize,
        payloadOffset,
        payloadSize,
        manifestOffset,
        manifestSize,
        footerStart
      )
    ) {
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

      const actualRuntimeDigest = computeCanonicalRuntimeSha256(buf, runtimeSize);
      const runtimeDigestValid = actualRuntimeDigest.equals(runtimeSha256);
      const trailerValid = verifyPeAuthenticodeTrailer(buf, runtimeSize, end);

      let signatureValid = false;
      try {
        const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, pubkey]);
        const pubKeyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
        const useSetup = payloadSize > 0 || uninstSig.every((b) => b === 0);
        const msg = buildV3SigningMessage({
          domain: useSetup ? SFX_V3_DOMAIN_SETUP : SFX_V3_DOMAIN_UNINSTALLER,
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
          runtimeDigestValid &&
          trailerValid &&
          crypto.verify(null, msg, pubKeyObj, useSetup ? setupSig : uninstSig);
      } catch {
        signatureValid = false;
      }

      return {
        hasFooter: true,
        formatVersion: 3,
        isV2Armored: true,
        isV3Signed: true,
        isV4HybridSigned: false,
        signatureValid,
        ed25519SignatureValid: signatureValid,
        runtimeDigestValid,
        trailerValid,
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
      isV4HybridSigned: false,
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
