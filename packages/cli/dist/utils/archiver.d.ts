import { Readable } from 'node:stream';
export interface ArchiveResult {
    compressedBytes: number;
    format: 'tar.zst' | 'zip';
    fileCount: number;
    uncompressedBytes: number;
}
/**
 * Creates a streaming USTAR Readable that reads files in 256 KB chunks with O(1) memory footprint.
 */
export declare function createStreamingTarStream(sourceDir: string): {
    stream: Readable;
    fileCount: number;
    uncompressedBytes: number;
};
export declare function buildTarBuffer(sourceDir: string): {
    tarBuffer: Buffer;
    fileCount: number;
    uncompressedBytes: number;
};
export declare function createPayloadArchive(sourceDir: string, outputFile: string, preferZstd?: boolean): Promise<number>;
export declare function createPayloadArchiveDetailed(sourceDir: string, outputFile: string, preferZstd?: boolean): Promise<ArchiveResult>;
/**
 * Pure-Node streaming PKZIP (DEFLATE + Data Descriptor / UTF-8) writer with zero external dependencies
 * and O(1) memory usage, eliminating the entire `archiver -> glob -> minimatch` dependency tree.
 */
export declare function createZipArchive(sourceDir: string, outputFile: string): Promise<number>;
