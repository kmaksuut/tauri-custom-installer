import { spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedWindowsCommand {
  resolvedPath: string;
  isBatch: boolean;
}

const BATCH_EXTS = new Set(['.cmd', '.bat']);

/**
 * Escapes an argument safely when invoking a Windows `.cmd` / `.bat` shim through `cmd.exe`.
 * Native `.exe` / `.com` binaries NEVER pass through `cmd.exe` and use direct `shell: false` argv.
 */
export function escapeCmdBatchArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  const hasSpecial = /[\s"&^|<>()%!]/.test(arg);
  if (!hasSpecial) {
    return arg;
  }
  const crtQuoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  return crtQuoted.replace(/([&|<>()%!^])/g, '^$1');
}

/**
 * Resolves a command name on Windows against `PATH` and `PATHEXT` so native `.exe`/`.com`
 * executables can be spawned directly with `shell: false` (eliminating `cmd.exe` injection risks).
 */
export function resolveWindowsExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): ResolvedWindowsCommand {
  const trimmed = command.trim();
  const hasSep = trimmed.includes('\\') || trimmed.includes('/');
  const ext = path.extname(trimmed).toLowerCase();

  if (hasSep) {
    return {
      resolvedPath: trimmed,
      isBatch: BATCH_EXTS.has(ext),
    };
  }

  const pathExts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const pathDirs = (env.PATH || env.Path || '')
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean);

  const candidates = ext ? [trimmed] : pathExts.map((pe) => `${trimmed}${pe}`);
  for (const dir of pathDirs) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) {
        return {
          resolvedPath: full,
          isBatch: BATCH_EXTS.has(path.extname(full).toLowerCase()),
        };
      }
    }
  }

  return {
    resolvedPath: trimmed,
    isBatch: BATCH_EXTS.has(ext),
  };
}

function redactSensitiveArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    out.push(args[i]);
    if (args[i].toLowerCase() === '/p' && i + 1 < args.length) {
      out.push('***');
      i++;
    }
  }
  return out;
}

export function runProcess(
  command: string,
  args: string[],
  options: ExecOptions = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === 'win32';
    const cwd = options.cwd || process.cwd();
    const env = { ...process.env, ...options.env };

    let proc: ChildProcess;
    if (isWindows) {
      const resolved = resolveWindowsExecutable(command, env);
      if (resolved.isBatch) {
        const cmdLine = [
          escapeCmdBatchArg(resolved.resolvedPath),
          ...args.map(escapeCmdBatchArg),
        ].join(' ');
        proc = spawn(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/s', '/c', `"${cmdLine}"`],
          {
            cwd,
            env,
            stdio: 'inherit',
            shell: false,
            windowsVerbatimArguments: true,
          }
        );
      } else {
        proc = spawn(resolved.resolvedPath, args, {
          cwd,
          env,
          stdio: 'inherit',
          shell: false,
        });
      }
    } else {
      proc = spawn(command, args, {
        cwd,
        env,
        stdio: 'inherit',
        shell: false,
      });
    }

    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const safeArgs = redactSensitiveArgs(args).join(' ');
        reject(new Error(`Command '${command} ${safeArgs}' exited with code ${code}`));
      }
    });

    proc.on('error', (err) => {
      reject(err);
    });
  });
}

export function tryExecOutput(
  command: string,
  args: string[],
  cwd: string = process.cwd()
): string | null {
  try {
    if (process.platform === 'win32') {
      const resolved = resolveWindowsExecutable(command, process.env);
      if (resolved.isBatch) {
        const cmdLine = [
          escapeCmdBatchArg(resolved.resolvedPath),
          ...args.map(escapeCmdBatchArg),
        ].join(' ');
        const res = spawnSync(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/s', '/c', `"${cmdLine}"`],
          {
            cwd,
            stdio: ['ignore', 'pipe', 'ignore'],
            encoding: 'utf8',
            shell: false,
            windowsVerbatimArguments: true,
          }
        );
        return res.status === 0 && typeof res.stdout === 'string' ? res.stdout.trim() : null;
      }
      return execFileSync(resolved.resolvedPath, args, {
        cwd,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
      }).trim();
    }
    return execFileSync(command, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

export interface ResolvedTauriCli {
  command: string;
  prefixArgs: string[];
  source: 'local' | 'global' | 'cargo';
  version?: string;
}

/**
 * Resolves the Tauri CLI binary across local `node_modules/.bin` directories (supporting
 * Windows `tauri.exe` created by Bun, `tauri.cmd` created by npm/pnpm/yarn, and POSIX `tauri`),
 * global `PATH`, or `cargo tauri`.
 */
export function resolveTauriCliCommand(searchDirs: string[] = [process.cwd()]): ResolvedTauriCli | null {
  const dirsToCheck: string[] = [];
  const seen = new Set<string>();

  for (const startDir of searchDirs) {
    let curr = path.resolve(startDir);
    while (curr && !seen.has(curr)) {
      seen.add(curr);
      dirsToCheck.push(curr);
      const parent = path.dirname(curr);
      if (parent === curr) break;
      curr = parent;
    }
  }

  const binNames =
    process.platform === 'win32'
      ? ['tauri.exe', 'tauri.cmd', 'tauri']
      : ['tauri'];

  for (const dir of dirsToCheck) {
    for (const binName of binNames) {
      const candidate = path.join(dir, 'node_modules', '.bin', binName);
      if (fs.existsSync(candidate)) {
        const version = tryExecOutput(candidate, ['-V'], dir) ?? undefined;
        return {
          command: candidate,
          prefixArgs: [],
          source: 'local',
          version,
        };
      }
    }
  }

  const probeDir = searchDirs[0] ? path.resolve(searchDirs[0]) : process.cwd();

  const globalVersion = tryExecOutput('tauri', ['-V'], probeDir);
  if (globalVersion) {
    return {
      command: 'tauri',
      prefixArgs: [],
      source: 'global',
      version: globalVersion,
    };
  }

  const cargoVersion = tryExecOutput('cargo', ['tauri', '-V'], probeDir);
  if (cargoVersion) {
    return {
      command: 'cargo',
      prefixArgs: ['tauri'],
      source: 'cargo',
      version: cargoVersion,
    };
  }

  return null;
}

/**
 * Splits a shell-style command line into executable and argument tokens,
 * preserving spaces inside single or double quotes.
 */
export function splitCommandLine(commandLine: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < commandLine.length; i++) {
    const ch = commandLine[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }

  if (hasToken) {
    args.push(current);
  }
  return args;
}
