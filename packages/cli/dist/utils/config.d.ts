export interface TciFileAssociation {
    ext: string;
    name: string;
    description?: string;
    mimeType?: string;
    icon?: string;
}
export interface TciCertificateConfig {
    path: string;
    store?: 'Root' | 'TrustedPublisher' | 'CA' | 'My';
    scope?: 'currentUser' | 'localMachine';
    sha256Thumbprint?: string;
    removeOnUninstall?: boolean;
    allowRootCa?: boolean;
}
export interface TciUserConfig {
    template?: string;
    productName?: string;
    /** @deprecated Alias for `productName` */
    appName?: string;
    identifier?: string;
    /** @deprecated Alias for `identifier` */
    appId?: string;
    version?: string;
    publisher?: string;
    mainBinaryName?: string;
    /** @deprecated Alias for `mainBinaryName` */
    executableName?: string;
    /** @deprecated Alias for `ui.root` */
    uiRoot?: string;
    /** @deprecated Alias for `install.mode` */
    installMode?: 'perUser' | 'perMachine' | 'both';
    obfuscate?: boolean;
    certificates?: TciCertificateConfig[];
    ui?: {
        root?: string;
        build?: string;
        outDir?: string;
        window?: {
            width?: number;
            height?: number;
            transparent?: boolean;
            resizable?: boolean;
            /** Keep the OS window border/outline around the frameless installer window (default: false). */
            frame?: boolean;
        };
    };
    install?: {
        mode?: 'perUser' | 'perMachine' | 'both';
        defaultDir?: string;
        allowDowngrade?: boolean;
        shortcuts?: {
            desktop?: boolean;
            startMenu?: boolean;
            startMenuFolder?: string;
        };
        autostart?: 'ask' | 'always' | 'never';
        runAfterInstall?: boolean;
        license?: string;
        addToPath?: boolean;
    };
    compression?: 'zstd' | 'zip' | 'none';
    sign?: {
        command?: string;
        certificateThumbprint?: string;
        timestampUrl?: string;
        pfxPath?: string;
        passwordEnv?: string;
        requireAuthenticode?: boolean;
        ed25519PrivateKeyPath?: string;
        ed25519PrivateKeyEnv?: string;
        ed25519PublicKeyHex?: string;
        mlDsa65SeedPath?: string;
        mlDsa65SeedEnv?: string;
        mlDsa65PublicKeySha256?: string;
    };
    output?: string;
    arch?: Array<'x64' | 'arm64' | 'x86'>;
}
export declare function defineConfig(config: TciUserConfig): TciUserConfig;
export interface AppConfig {
    appName: string;
    version: string;
    identifier: string;
    executableName: string;
    publisher: string;
    installMode: 'perUser' | 'perMachine' | 'both';
    defaultInstallDir?: string;
    allowDowngrade: boolean;
    createDesktopShortcut: boolean;
    createStartMenuShortcut: boolean;
    startMenuFolder?: string;
    autostart: 'ask' | 'always' | 'never';
    runAfterInstall: boolean;
    licenseText?: string;
    addToPath: boolean;
    compression: 'zstd' | 'zip' | 'none';
    obfuscate: boolean;
    uiRoot: string;
    uiOutDir: string;
    outputDir: string;
    resources: string[] | Record<string, string>;
    externalBin: string[];
    fileAssociations: TciFileAssociation[];
    urlSchemes: string[];
    certificates: TciCertificateConfig[];
    signCommand?: string;
    certificateThumbprint?: string;
    timestampUrl?: string;
    signPfxPath?: string;
    signPasswordEnv?: string;
    requireAuthenticode?: boolean;
    ed25519PrivateKeyPath?: string;
    ed25519PrivateKeyEnv?: string;
    ed25519PublicKeyHex?: string;
    mlDsa65SeedPath?: string;
    mlDsa65SeedEnv?: string;
    mlDsa65PublicKeySha256?: string;
    createUpdaterArtifacts: boolean;
    windowFrame: boolean;
}
export type PackageManager = 'bun' | 'npm' | 'pnpm' | 'yarn';
export declare function detectPackageManager(cwd?: string): PackageManager;
export interface ResolvedProjectRoot {
    projectRoot: string;
    resolvedFromParent: boolean;
}
/**
 * Resolves the workspace root directory containing `tci.config.json` or `installer/`.
 * If invoked from inside `./installer`, automatically walks up to the parent directory.
 */
export declare function resolveProjectRoot(cwd?: string): ResolvedProjectRoot;
/**
 * Ensures `.gitignore` in the project root excludes temporary installer staging files
 * and private signing secrets (`certs/`, `*.key.pem`, `*.seed.hex`, `*.pfx`).
 */
export declare function ensureProjectGitignore(cwd: string): void;
/**
 * Merges `sign` configuration fields into `<projectRoot>/tci.config.json` when present.
 * Returns true if `tci.config.json` existed and was updated.
 */
export declare function mergeTciConfigSign(projectRoot: string, signPatch: NonNullable<TciUserConfig['sign']>): boolean;
/**
 * Appends or updates a pinned certificate entry in `<projectRoot>/tci.config.json` `certificates[]`.
 * Returns true if `tci.config.json` existed and was updated.
 */
export declare function upsertTciConfigCertificate(projectRoot: string, certEntry: TciCertificateConfig): boolean;
/**
 * Ensures `installer/vite.config.{ts,js,mts}` ignores `src-tauri/`, `.tci/`, and
 * `.payload_staging/` with both globs and Windows-safe RegExps so parallel Cargo
 * builds never trigger `EBUSY: resource busy or locked` crashes in Vite's watcher.
 */
export declare function ensureViteDevWatchIgnored(installerDir: string): boolean;
/**
 * Ensures `installer/src-tauri/Cargo.toml` defines `custom-protocol` as a default Cargo
 * feature instead of hardcoding it on `tauri` dependencies, allowing `tauri dev`
 * (`--no-default-features`) to connect cleanly to Vite's live `devUrl`.
 */
export declare function ensureCargoCustomProtocolFeature(installerDir: string): boolean;
export declare function detectAppConfig(cwd?: string): AppConfig;
