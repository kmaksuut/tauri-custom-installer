import { type AppConfig } from '../utils/config';
export interface BuildOptions {
    release?: boolean;
    debug?: boolean;
    skipAppBuild?: boolean;
    arch?: string;
    sign?: boolean;
    allowUnpinned?: boolean;
    dryRun?: boolean;
}
export interface ResolvedSigningKey {
    signingPrivateKeyPem?: string;
    derivedPubkeyHex?: string;
}
export declare function resolveAndValidateSigningKey(cwd: string, appConfig: Pick<AppConfig, 'ed25519PrivateKeyEnv' | 'ed25519PrivateKeyPath' | 'ed25519PublicKeyHex'>): ResolvedSigningKey;
export declare function resolveTauriUpdaterSignature(setupExePath: string, cwd: string): Promise<string | undefined>;
export declare function syncAppIconsToInstaller(cwd: string, installerDir: string): boolean;
export declare function runBuild(options: BuildOptions): Promise<void>;
