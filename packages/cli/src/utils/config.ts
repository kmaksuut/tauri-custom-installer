import fs from 'node:fs';
import path from 'node:path';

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

export function defineConfig(config: TciUserConfig): TciUserConfig {
  return config;
}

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

export function detectPackageManager(cwd: string = process.cwd()): PackageManager {
  const ua = process.env.npm_config_user_agent || '';
  if (ua.startsWith('bun/')) return 'bun';
  if (ua.startsWith('pnpm/')) return 'pnpm';
  if (ua.startsWith('yarn/')) return 'yarn';

  let curr = path.resolve(cwd);
  while (curr) {
    if (fs.existsSync(path.join(curr, 'bun.lock')) || fs.existsSync(path.join(curr, 'bun.lockb'))) {
      return 'bun';
    }
    if (fs.existsSync(path.join(curr, 'pnpm-lock.yaml'))) {
      return 'pnpm';
    }
    if (fs.existsSync(path.join(curr, 'yarn.lock'))) {
      return 'yarn';
    }
    if (fs.existsSync(path.join(curr, 'package-lock.json'))) {
      return 'npm';
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }

  return 'npm';
}

export interface ResolvedProjectRoot {
  projectRoot: string;
  resolvedFromParent: boolean;
}

/**
 * Resolves the workspace root directory containing `tci.config.json` or `installer/`.
 * If invoked from inside `./installer`, automatically walks up to the parent directory.
 */
export function resolveProjectRoot(cwd: string = process.cwd()): ResolvedProjectRoot {
  const resolved = path.resolve(cwd);
  if (
    fs.existsSync(path.join(resolved, 'tci.config.json')) ||
    fs.existsSync(path.join(resolved, 'installer'))
  ) {
    return { projectRoot: resolved, resolvedFromParent: false };
  }

  const parent = path.dirname(resolved);
  if (
    parent !== resolved &&
    (fs.existsSync(path.join(parent, 'tci.config.json')) ||
      (path.basename(resolved).toLowerCase() === 'installer' &&
        fs.existsSync(path.join(parent, 'installer'))))
  ) {
    return { projectRoot: parent, resolvedFromParent: true };
  }

  return { projectRoot: resolved, resolvedFromParent: false };
}

/**
 * Ensures `.gitignore` in the project root excludes temporary installer staging files
 * and private signing secrets (`certs/`, `*.key.pem`, `*.seed.hex`, `*.pfx`).
 */
export function ensureProjectGitignore(cwd: string): void {
  const gitignorePath = path.join(cwd, '.gitignore');
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const additions: string[] = [];
  for (const entry of [
    '.tci/',
    'installer/.payload_staging/',
    'installer/src-tauri/payload/',
    'certs/',
    '*.pfx',
    '*.p12',
    '*.key',
    '*.key.pem',
    '*.seed.hex',
  ]) {
    if (!existing.includes(entry)) {
      additions.push(entry);
    }
  }
  if (additions.length > 0) {
    const prefix = existing.trimEnd();
    const content = prefix.length > 0 ? `${prefix}\n${additions.join('\n')}\n` : `${additions.join('\n')}\n`;
    fs.writeFileSync(gitignorePath, content, 'utf8');
  }
}

/**
 * Merges `sign` configuration fields into `<projectRoot>/tci.config.json` when present.
 * Returns true if `tci.config.json` existed and was updated.
 */
export function mergeTciConfigSign(
  projectRoot: string,
  signPatch: NonNullable<TciUserConfig['sign']>
): boolean {
  const tciConfigPath = path.join(projectRoot, 'tci.config.json');
  if (!fs.existsSync(tciConfigPath)) {
    return false;
  }
  const raw = JSON.parse(fs.readFileSync(tciConfigPath, 'utf8')) as TciUserConfig;
  raw.sign = {
    ...(raw.sign || {}),
    ...signPatch,
  };
  fs.writeFileSync(tciConfigPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  return true;
}

/**
 * Appends or updates a pinned certificate entry in `<projectRoot>/tci.config.json` `certificates[]`.
 * Returns true if `tci.config.json` existed and was updated.
 */
export function upsertTciConfigCertificate(
  projectRoot: string,
  certEntry: TciCertificateConfig
): boolean {
  const tciConfigPath = path.join(projectRoot, 'tci.config.json');
  if (!fs.existsSync(tciConfigPath)) {
    return false;
  }
  const raw = JSON.parse(fs.readFileSync(tciConfigPath, 'utf8')) as TciUserConfig;
  const list = Array.isArray(raw.certificates) ? [...raw.certificates] : [];
  const normalizedPath = certEntry.path.replace(/\\/g, '/');
  const idx = list.findIndex((c) => c.path.replace(/\\/g, '/') === normalizedPath);
  const nextEntry = { ...certEntry, path: normalizedPath };
  if (idx >= 0) {
    list[idx] = nextEntry;
  } else {
    list.push(nextEntry);
  }
  raw.certificates = list;
  fs.writeFileSync(tciConfigPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  return true;
}

const VITE_WATCH_IGNORED_BLOCK = `    watch: {
      ignored: [
        '**/src-tauri/**',
        '**/.tci/**',
        '**/.payload_staging/**',
        /[\\\\/]src-tauri(?:[\\\\/]|$)/,
        /[\\\\/]\\.tci(?:[\\\\/]|$)/,
        /[\\\\/]\\.payload_staging(?:[\\\\/]|$)/,
      ],
    },`;

/**
 * Ensures `installer/vite.config.{ts,js,mts}` ignores `src-tauri/`, `.tci/`, and
 * `.payload_staging/` with both globs and Windows-safe RegExps so parallel Cargo
 * builds never trigger `EBUSY: resource busy or locked` crashes in Vite's watcher.
 */
export function ensureViteDevWatchIgnored(installerDir: string): boolean {
  for (const viteName of ['vite.config.ts', 'vite.config.js', 'vite.config.mts']) {
    const vitePath = path.join(installerDir, viteName);
    if (!fs.existsSync(vitePath)) continue;
    const content = fs.readFileSync(vitePath, 'utf8');
    if (content.includes('src-tauri(?:')) {
      return false;
    }

    let updated: string | null = null;
    if (/watch\s*:\s*\{\s*ignored\s*:\s*\[[^\]]*src-tauri[^\]]*\]\s*,?\s*\}\s*,?/m.test(content)) {
      updated = content.replace(
        /[ \t]*watch\s*:\s*\{\s*ignored\s*:\s*\[[^\]]*src-tauri[^\]]*\]\s*,?\s*\}\s*,?/m,
        VITE_WATCH_IGNORED_BLOCK
      );
    } else if (/\bserver\s*:\s*\{/.test(content)) {
      updated = content.replace(/\bserver\s*:\s*\{/, `server: {\n${VITE_WATCH_IGNORED_BLOCK}`);
    } else if (/defineConfig\s*\(\s*\{/.test(content)) {
      updated = content.replace(
        /defineConfig\s*\(\s*\{/,
        `defineConfig({\n  server: {\n${VITE_WATCH_IGNORED_BLOCK}\n  },`
      );
    }

    if (updated && updated !== content) {
      fs.writeFileSync(vitePath, updated, 'utf8');
      return true;
    }
    return false;
  }
  return false;
}

/**
 * Ensures `installer/src-tauri/Cargo.toml` defines `custom-protocol` as a default Cargo
 * feature instead of hardcoding it on `tauri` dependencies, allowing `tauri dev`
 * (`--no-default-features`) to connect cleanly to Vite's live `devUrl`.
 */
export function ensureCargoCustomProtocolFeature(installerDir: string): boolean {
  const cargoPath = path.join(installerDir, 'src-tauri', 'Cargo.toml');
  if (!fs.existsSync(cargoPath)) return false;
  let cargoStr = fs.readFileSync(cargoPath, 'utf8');
  const orig = cargoStr;

  cargoStr = cargoStr.replace(
    /features\s*=\s*\[\s*"wry"\s*,\s*"custom-protocol"\s*\]/g,
    'features = ["wry"]'
  );
  if (!/^\[features\]/m.test(cargoStr)) {
    const featureBlock =
      '\n[features]\ndefault = ["custom-protocol"]\ncustom-protocol = ["tauri/custom-protocol"]\n';
    if (/^\[workspace\]/m.test(cargoStr)) {
      cargoStr = cargoStr.replace(/\s*\[workspace\]/m, `${featureBlock}\n[workspace]`);
    } else {
      cargoStr = `${cargoStr.trimEnd()}\n${featureBlock}`;
    }
  }

  if (cargoStr !== orig) {
    fs.writeFileSync(cargoPath, cargoStr, 'utf8');
    return true;
  }
  return false;
}

export function detectAppConfig(cwd: string = process.cwd()): AppConfig {
  let appName = 'MyTauriApp';
  let version = '1.0.0';
  let identifier = 'com.tauri.custominstaller';
  let publisher = 'Tauri Developer';
  let cargoBinName: string | null = null;
  let resources: string[] | Record<string, string> = [];
  let externalBin: string[] = [];
  let fileAssociations: TciFileAssociation[] = [];
  let urlSchemes: string[] = [];
  let signCommand: string | undefined;
  let certificateThumbprint: string | undefined;
  let timestampUrl: string | undefined;
  let signPfxPath: string | undefined;
  let signPasswordEnv: string | undefined;
  let requireAuthenticode = false;
  let ed25519PrivateKeyPath: string | undefined;
  let ed25519PrivateKeyEnv: string | undefined;
  let ed25519PublicKeyHex: string | undefined;
  let mlDsa65SeedPath: string | undefined;
  let mlDsa65SeedEnv: string | undefined;
  let mlDsa65PublicKeySha256: string | undefined;
  let certificates: TciCertificateConfig[] = [];
  let createUpdaterArtifacts = false;
  let installMode: 'perUser' | 'perMachine' | 'both' = 'perUser';
  let startMenuFolder: string | undefined;

  // 1. Check tauri.conf.json
  const tauriConfPaths = [
    path.join(cwd, 'src-tauri', 'tauri.conf.json'),
    path.join(cwd, 'tauri.conf.json'),
  ];

  for (const confPath of tauriConfPaths) {
    if (fs.existsSync(confPath)) {
      try {
        const content = JSON.parse(fs.readFileSync(confPath, 'utf8'));
        if (content.productName) appName = content.productName;
        if (content.version) version = content.version;
        if (content.identifier) identifier = content.identifier;
        if (content.bundle?.publisher) publisher = content.bundle.publisher;
        if (content.mainBinaryName) cargoBinName = content.mainBinaryName;
        if (content.bundle?.resources) resources = content.bundle.resources;
        if (Array.isArray(content.bundle?.externalBin)) externalBin = content.bundle.externalBin;
        if (Array.isArray(content.bundle?.fileAssociations)) {
          fileAssociations = content.bundle.fileAssociations.map((a: Record<string, unknown>) => ({
            ext: Array.isArray(a.ext) ? String(a.ext[0] || '') : String(a.ext || ''),
            name: String(a.name || a.ext || 'Document'),
            description: a.description ? String(a.description) : undefined,
            mimeType: a.mimeType ? String(a.mimeType) : undefined,
          }));
        }
        if (content.bundle?.windows?.nsis?.installMode) {
          const mode = content.bundle.windows.nsis.installMode;
          if (mode === 'perMachine' || mode === 'both') installMode = mode;
        }
        if (content.bundle?.windows?.nsis?.startMenuFolder) {
          startMenuFolder = String(content.bundle.windows.nsis.startMenuFolder);
        }
        if (content.bundle?.windows?.signCommand) {
          signCommand =
            typeof content.bundle.windows.signCommand === 'string'
              ? content.bundle.windows.signCommand
              : content.bundle.windows.signCommand.cmd;
        }
        if (content.bundle?.windows?.certificateThumbprint) {
          certificateThumbprint = String(content.bundle.windows.certificateThumbprint);
        }
        if (content.bundle?.windows?.timestampUrl) {
          timestampUrl = String(content.bundle.windows.timestampUrl);
        }
        if (content.bundle?.createUpdaterArtifacts) {
          createUpdaterArtifacts = Boolean(content.bundle.createUpdaterArtifacts);
        }
        const deepLinkSchemes =
          content.plugins?.['deep-link']?.desktop?.schemes ||
          content.plugins?.['deep-link']?.schemes;
        if (Array.isArray(deepLinkSchemes)) {
          urlSchemes = deepLinkSchemes.map(String);
        }
        break;
      } catch {
        // ignore parse errors
      }
    }
  }

  // 2. Check src-tauri/Cargo.toml for binary package name
  const cargoTomlPath = path.join(cwd, 'src-tauri', 'Cargo.toml');
  if (!cargoBinName && fs.existsSync(cargoTomlPath)) {
    try {
      const cargoContent = fs.readFileSync(cargoTomlPath, 'utf8');
      const nameMatch = cargoContent.match(/^\s*name\s*=\s*"([^"]+)"/m);
      if (nameMatch && nameMatch[1]) {
        cargoBinName = nameMatch[1];
      }
    } catch {
      // ignore
    }
  }

  // 3. Check package.json & optional "installer" config key
  let userConfig: TciUserConfig = {};
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.name && appName === 'MyTauriApp') {
        appName = pkg.name;
      }
      if (pkg.version && version === '1.0.0') {
        version = pkg.version;
      }
      if (pkg.author && publisher === 'Tauri Developer') {
        publisher = typeof pkg.author === 'string' ? pkg.author : pkg.author.name || publisher;
      }
      if (pkg.installer && typeof pkg.installer === 'object') {
        userConfig = { ...userConfig, ...pkg.installer };
      }
    } catch {
      // ignore
    }
  }

  // 4. Check tci.config.json
  const tciJsonPath = path.join(cwd, 'tci.config.json');
  if (fs.existsSync(tciJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(tciJsonPath, 'utf8'));
      userConfig = { ...userConfig, ...parsed };
    } catch {
      // ignore
    }
  }

  if (userConfig.productName || userConfig.appName) {
    appName = userConfig.productName || userConfig.appName!;
  }
  if (userConfig.version) version = userConfig.version;
  if (userConfig.identifier || userConfig.appId) {
    identifier = userConfig.identifier || userConfig.appId!;
  }
  if (userConfig.publisher) publisher = userConfig.publisher;
  if (userConfig.mainBinaryName || userConfig.executableName) {
    cargoBinName = userConfig.mainBinaryName || userConfig.executableName!;
  }
  if (userConfig.install?.mode || userConfig.installMode) {
    installMode = userConfig.install?.mode || userConfig.installMode!;
  }
  if (userConfig.install?.shortcuts?.startMenuFolder) {
    startMenuFolder = userConfig.install.shortcuts.startMenuFolder;
  }
  if (userConfig.sign?.command) signCommand = userConfig.sign.command;
  if (userConfig.sign?.certificateThumbprint) {
    certificateThumbprint = userConfig.sign.certificateThumbprint;
  }
  if (userConfig.sign?.timestampUrl) timestampUrl = userConfig.sign.timestampUrl;
  if (userConfig.sign?.pfxPath) signPfxPath = userConfig.sign.pfxPath;
  if (userConfig.sign?.passwordEnv) signPasswordEnv = userConfig.sign.passwordEnv;
  if (userConfig.sign?.requireAuthenticode) {
    requireAuthenticode = Boolean(userConfig.sign.requireAuthenticode);
  }
  if (userConfig.sign?.ed25519PrivateKeyPath) {
    ed25519PrivateKeyPath = userConfig.sign.ed25519PrivateKeyPath;
  }
  if (userConfig.sign?.ed25519PrivateKeyEnv) {
    ed25519PrivateKeyEnv = userConfig.sign.ed25519PrivateKeyEnv;
  }
  if (userConfig.sign?.ed25519PublicKeyHex) {
    ed25519PublicKeyHex = userConfig.sign.ed25519PublicKeyHex;
  }
  if (userConfig.sign?.mlDsa65SeedPath) {
    mlDsa65SeedPath = userConfig.sign.mlDsa65SeedPath;
  }
  if (userConfig.sign?.mlDsa65SeedEnv) {
    mlDsa65SeedEnv = userConfig.sign.mlDsa65SeedEnv;
  }
  if (userConfig.sign?.mlDsa65PublicKeySha256) {
    mlDsa65PublicKeySha256 = userConfig.sign.mlDsa65PublicKeySha256;
  }
  if (Array.isArray(userConfig.certificates)) {
    certificates = userConfig.certificates.filter((c) => Boolean(c && c.path));
  }

  let licenseText: string | undefined;
  const licenseCandidate = userConfig.install?.license
    ? path.resolve(cwd, userConfig.install.license)
    : path.join(cwd, 'LICENSE');
  if (fs.existsSync(licenseCandidate) && fs.statSync(licenseCandidate).isFile()) {
    try {
      licenseText = fs.readFileSync(licenseCandidate, 'utf8');
    } catch {
      // ignore
    }
  }

  const baseExe = cargoBinName
    ? cargoBinName
    : appName.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const cleanExeName = baseExe.endsWith('.exe') ? baseExe : `${baseExe}.exe`;

  const uiRoot = userConfig.ui?.root || userConfig.uiRoot || './installer';
  const uiOutDir = userConfig.ui?.outDir || path.join(uiRoot, 'dist');
  const outputDir = userConfig.output || './dist';

  return {
    appName,
    version,
    identifier,
    executableName: cleanExeName,
    publisher,
    installMode,
    defaultInstallDir: userConfig.install?.defaultDir,
    allowDowngrade: userConfig.install?.allowDowngrade ?? false,
    createDesktopShortcut: userConfig.install?.shortcuts?.desktop ?? true,
    createStartMenuShortcut: userConfig.install?.shortcuts?.startMenu ?? true,
    startMenuFolder,
    autostart: userConfig.install?.autostart ?? 'ask',
    runAfterInstall: userConfig.install?.runAfterInstall ?? true,
    licenseText,
    addToPath: userConfig.install?.addToPath ?? false,
    compression: userConfig.compression ?? 'zstd',
    obfuscate: userConfig.obfuscate ?? true,
    uiRoot,
    uiOutDir,
    outputDir,
    resources,
    externalBin,
    fileAssociations,
    urlSchemes,
    certificates,
    signCommand,
    certificateThumbprint,
    timestampUrl,
    signPfxPath,
    signPasswordEnv,
    requireAuthenticode,
    ed25519PrivateKeyPath,
    ed25519PrivateKeyEnv,
    ed25519PublicKeyHex,
    mlDsa65SeedPath,
    mlDsa65SeedEnv,
    mlDsa65PublicKeySha256,
    createUpdaterArtifacts,
    windowFrame: userConfig.ui?.window?.frame ?? false,
  };
}
