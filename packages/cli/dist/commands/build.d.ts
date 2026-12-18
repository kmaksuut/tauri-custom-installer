import { type AppConfig } from '../utils/config';
export interface BuildOptions {
    release?: boolean;
    debug?: boolean;
    skipAppBuild?: boolean;
    arch?: string;
    sign?: boolean;
    requireAuthenticode?: boolean;
    dryRun?: boolean;
    autoKeygen?: boolean;
    hybrid?: boolean;
}
export interface ResolvedSigningKey {
    signingPrivateKeyPem?: string;
    derivedPubkeyHex?: string;
    mlDsa65SeedHex?: string;
    derivedPqPubkeySha256Hex?: string;
}
export declare function validatePrivateKeyFileHygiene(filePath: string, cwd?: string): void;
export declare function resolveAndValidateSigningKey(cwd: string, appConfig: Pick<AppConfig, 'ed25519PrivateKeyEnv' | 'ed25519PrivateKeyPath' | 'ed25519PublicKeyHex'> & Partial<Pick<AppConfig, 'mlDsa65SeedEnv' | 'mlDsa65SeedPath' | 'mlDsa65PublicKeySha256'>>, options?: {
    requireKey?: boolean;
}): ResolvedSigningKey;
export declare function resolveTauriUpdaterSignature(setupExePath: string, cwd: string): Promise<string | undefined>;
export declare function syncAppIconsToInstaller(cwd: string, installerDir: string): boolean;
export declare function runBuild(options: BuildOptions): Promise<void>;
export declare function resolveOrBuildRuntimeExecutable(_cwd: string, installerDir: string, appConfig: AppConfig, isRelease: boolean, pinnedPubkeyHex?: string, pinnedPqPubkeySha256Hex?: string): Promise<string>;
export declare function signExecutableIfConfigured(cwd: string, exePath: string, appConfig: AppConfig): Promise<string>;
