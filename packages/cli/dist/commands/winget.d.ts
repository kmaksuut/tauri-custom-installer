export interface WingetOptions {
    url?: string;
    out?: string;
    outDir?: string;
}
export declare function runWinget(options?: WingetOptions): void;
