export interface ObfuscateOptions {
    seedHex?: string;
}
export interface ObfuscateResult {
    filesProcessed: number;
    sourcemapsRemoved: number;
    stringsEncoded: number;
    bytesBefore: number;
    bytesAfter: number;
}
export declare function obfuscateUiBundleDirectory(distDir: string, options?: ObfuscateOptions): ObfuscateResult;
