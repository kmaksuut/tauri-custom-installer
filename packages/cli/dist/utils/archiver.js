"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createStreamingTarStream = createStreamingTarStream;
exports.buildTarBuffer = buildTarBuffer;
exports.createPayloadArchive = createPayloadArchive;
exports.createPayloadArchiveDetailed = createPayloadArchiveDetailed;
exports.createZipArchive = createZipArchive;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_stream_1 = require("node:stream");
const promises_1 = require("node:stream/promises");
const node_zlib_1 = __importDefault(require("node:zlib"));
const STREAM_ZSTD_SYNC_FALLBACK_MAX_BYTES = 256 * 1024 * 1024;
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();
function updateCrc32(crc, buf) {
    const nativeCrc = node_zlib_1.default.crc32;
    if (typeof nativeCrc === 'function') {
        return nativeCrc(buf, crc) >>> 0;
    }
    let c = (crc ^ 0xffffffff) >>> 0;
    for (let i = 0; i < buf.length; i++) {
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
function collectFilesSorted(rootDir, currentDir = rootDir, out = []) {
    if (!node_fs_1.default.existsSync(currentDir))
        return out;
    const entries = node_fs_1.default
        .readdirSync(currentDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
        const fullPath = node_path_1.default.join(currentDir, entry.name);
        if (entry.isDirectory()) {
            collectFilesSorted(rootDir, fullPath, out);
        }
        else if (entry.isFile()) {
            const relPath = node_path_1.default.relative(rootDir, fullPath).replace(/\\/g, '/');
            const size = node_fs_1.default.statSync(fullPath).size;
            out.push({ relPath, fullPath, size });
        }
    }
    return out;
}
function createUstarHeader(relPath, size) {
    const header = Buffer.alloc(512, 0);
    let name = relPath;
    let prefix = '';
    if (Buffer.byteLength(relPath, 'utf8') > 100) {
        const slashIdx = relPath.lastIndexOf('/');
        if (slashIdx > 0) {
            prefix = relPath.slice(0, slashIdx);
            name = relPath.slice(slashIdx + 1);
        }
    }
    header.write(name.slice(0, 100), 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefix) {
        header.write(prefix.slice(0, 155), 345, 155, 'utf8');
    }
    let chksum = 0;
    for (let i = 0; i < 512; i++) {
        chksum += header[i];
    }
    header.write(`${chksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    return header;
}
/**
 * Creates a streaming USTAR Readable that reads files in 256 KB chunks with O(1) memory footprint.
 */
function createStreamingTarStream(sourceDir) {
    const files = collectFilesSorted(sourceDir);
    let uncompressedBytes = 0;
    for (const f of files) {
        uncompressedBytes += f.size;
    }
    async function* generateTarBlocks() {
        for (const file of files) {
            yield createUstarHeader(file.relPath, file.size);
            let written = 0;
            const rs = node_fs_1.default.createReadStream(file.fullPath, { highWaterMark: 256 * 1024 });
            for await (const chunk of rs) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                written += buf.length;
                yield buf;
            }
            const rem = written % 512;
            if (rem !== 0) {
                yield Buffer.alloc(512 - rem, 0);
            }
        }
        yield Buffer.alloc(1024, 0);
    }
    return {
        stream: node_stream_1.Readable.from(generateTarBlocks()),
        fileCount: files.length,
        uncompressedBytes,
    };
}
function buildTarBuffer(sourceDir) {
    const files = collectFilesSorted(sourceDir);
    const chunks = [];
    let uncompressedBytes = 0;
    for (const file of files) {
        const content = node_fs_1.default.readFileSync(file.fullPath);
        uncompressedBytes += content.length;
        chunks.push(createUstarHeader(file.relPath, content.length));
        chunks.push(content);
        const rem = content.length % 512;
        if (rem !== 0) {
            chunks.push(Buffer.alloc(512 - rem, 0));
        }
    }
    chunks.push(Buffer.alloc(1024, 0));
    return {
        tarBuffer: Buffer.concat(chunks),
        fileCount: files.length,
        uncompressedBytes,
    };
}
async function createPayloadArchive(sourceDir, outputFile, preferZstd = true) {
    const res = await createPayloadArchiveDetailed(sourceDir, outputFile, preferZstd);
    return res.compressedBytes;
}
async function createPayloadArchiveDetailed(sourceDir, outputFile, preferZstd = true) {
    const parentDir = node_path_1.default.dirname(outputFile);
    if (!node_fs_1.default.existsSync(parentDir)) {
        node_fs_1.default.mkdirSync(parentDir, { recursive: true });
    }
    const createZstdCompress = node_zlib_1.default.createZstdCompress;
    const zstdCompressSync = node_zlib_1.default.zstdCompressSync;
    if (preferZstd && typeof createZstdCompress === 'function') {
        const { stream, fileCount, uncompressedBytes } = createStreamingTarStream(sourceDir);
        await (0, promises_1.pipeline)(stream, createZstdCompress(), node_fs_1.default.createWriteStream(outputFile));
        const compressedBytes = node_fs_1.default.statSync(outputFile).size;
        return {
            compressedBytes,
            format: 'tar.zst',
            fileCount,
            uncompressedBytes,
        };
    }
    const files = collectFilesSorted(sourceDir);
    let uncompressedBytes = 0;
    for (const f of files) {
        uncompressedBytes += f.size;
    }
    if (preferZstd &&
        typeof zstdCompressSync === 'function' &&
        uncompressedBytes <= STREAM_ZSTD_SYNC_FALLBACK_MAX_BYTES) {
        const { stream, fileCount } = createStreamingTarStream(sourceDir);
        const tarChunks = [];
        for await (const chunk of stream) {
            tarChunks.push(chunk);
        }
        const compressed = zstdCompressSync(Buffer.concat(tarChunks));
        node_fs_1.default.writeFileSync(outputFile, compressed);
        return {
            compressedBytes: compressed.length,
            format: 'tar.zst',
            fileCount,
            uncompressedBytes,
        };
    }
    const compressedBytes = await createZipArchive(sourceDir, outputFile);
    return {
        compressedBytes,
        format: 'zip',
        fileCount: files.length,
        uncompressedBytes,
    };
}
/**
 * Pure-Node streaming PKZIP (DEFLATE + Data Descriptor / UTF-8) writer with zero external dependencies
 * and O(1) memory usage, eliminating the entire `archiver -> glob -> minimatch` dependency tree.
 */
async function createZipArchive(sourceDir, outputFile) {
    const parentDir = node_path_1.default.dirname(outputFile);
    if (!node_fs_1.default.existsSync(parentDir)) {
        node_fs_1.default.mkdirSync(parentDir, { recursive: true });
    }
    const files = collectFilesSorted(sourceDir);
    const fd = node_fs_1.default.openSync(outputFile, 'w');
    let offset = 0;
    const centralRecords = [];
    const writeAll = (buf) => {
        node_fs_1.default.writeSync(fd, buf, 0, buf.length, offset);
        offset += buf.length;
    };
    // Deterministic DOS date/time: 1980-01-01 00:00:00 (date = 0x0021, time = 0x0000)
    const DOS_TIME = 0x0000;
    const DOS_DATE = 0x0021;
    // Bit 3 (data descriptor) | Bit 11 (UTF-8 filename)
    const FLAGS = 0x0008 | 0x0800;
    try {
        for (const file of files) {
            const nameBuf = Buffer.from(file.relPath, 'utf8');
            const localHeaderOffset = offset;
            const localHeader = Buffer.alloc(30 + nameBuf.length);
            localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
            localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
            localHeader.writeUInt16LE(FLAGS, 6);
            localHeader.writeUInt16LE(8, 8); // Compression method: DEFLATE (8)
            localHeader.writeUInt16LE(DOS_TIME, 10);
            localHeader.writeUInt16LE(DOS_DATE, 12);
            localHeader.writeUInt32LE(0, 14); // CRC-32 written in data descriptor
            localHeader.writeUInt32LE(0, 18); // Compressed size in data descriptor
            localHeader.writeUInt32LE(0, 22); // Uncompressed size in data descriptor
            localHeader.writeUInt16LE(nameBuf.length, 26);
            localHeader.writeUInt16LE(0, 28); // Extra field length
            nameBuf.copy(localHeader, 30);
            writeAll(localHeader);
            let crc = 0;
            let uncompressedSize = 0;
            let compressedSize = 0;
            const crcTap = new node_stream_1.Transform({
                transform(chunk, _enc, cb) {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    crc = updateCrc32(crc, buf);
                    uncompressedSize += buf.length;
                    cb(null, buf);
                },
            });
            const deflate = node_zlib_1.default.createDeflateRaw({ level: 9 });
            const sink = new node_stream_1.Transform({
                transform(chunk, _enc, cb) {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    writeAll(buf);
                    compressedSize += buf.length;
                    cb();
                },
            });
            await (0, promises_1.pipeline)(node_fs_1.default.createReadStream(file.fullPath, { highWaterMark: 256 * 1024 }), crcTap, deflate, sink);
            const dataDesc = Buffer.alloc(16);
            dataDesc.writeUInt32LE(0x08074b50, 0);
            dataDesc.writeUInt32LE(crc >>> 0, 4);
            dataDesc.writeUInt32LE(compressedSize >>> 0, 8);
            dataDesc.writeUInt32LE(uncompressedSize >>> 0, 12);
            writeAll(dataDesc);
            centralRecords.push({
                nameBuf,
                crc32: crc >>> 0,
                compressedSize,
                uncompressedSize,
                localHeaderOffset,
            });
        }
        const centralDirOffset = offset;
        for (const rec of centralRecords) {
            const cd = Buffer.alloc(46 + rec.nameBuf.length);
            cd.writeUInt32LE(0x02014b50, 0); // Central directory file header signature
            cd.writeUInt16LE(20, 4); // Version made by
            cd.writeUInt16LE(20, 6); // Version needed to extract
            cd.writeUInt16LE(FLAGS, 8);
            cd.writeUInt16LE(8, 10); // DEFLATE
            cd.writeUInt16LE(DOS_TIME, 12);
            cd.writeUInt16LE(DOS_DATE, 14);
            cd.writeUInt32LE(rec.crc32, 16);
            cd.writeUInt32LE(rec.compressedSize >>> 0, 20);
            cd.writeUInt32LE(rec.uncompressedSize >>> 0, 24);
            cd.writeUInt16LE(rec.nameBuf.length, 28);
            cd.writeUInt16LE(0, 30); // Extra field length
            cd.writeUInt16LE(0, 32); // File comment length
            cd.writeUInt16LE(0, 34); // Disk number start
            cd.writeUInt16LE(0, 36); // Internal file attributes
            cd.writeUInt32LE(0, 38); // External file attributes
            cd.writeUInt32LE(rec.localHeaderOffset >>> 0, 42);
            rec.nameBuf.copy(cd, 46);
            writeAll(cd);
        }
        const centralDirSize = offset - centralDirOffset;
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(0, 4);
        eocd.writeUInt16LE(0, 6);
        eocd.writeUInt16LE(centralRecords.length, 8);
        eocd.writeUInt16LE(centralRecords.length, 10);
        eocd.writeUInt32LE(centralDirSize >>> 0, 12);
        eocd.writeUInt32LE(centralDirOffset >>> 0, 16);
        eocd.writeUInt16LE(0, 20);
        writeAll(eocd);
    }
    finally {
        node_fs_1.default.closeSync(fd);
    }
    return offset;
}
