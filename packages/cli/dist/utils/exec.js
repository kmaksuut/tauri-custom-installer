"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.escapeCmdBatchArg = escapeCmdBatchArg;
exports.resolveWindowsExecutable = resolveWindowsExecutable;
exports.runProcess = runProcess;
exports.tryExecOutput = tryExecOutput;
exports.splitCommandLine = splitCommandLine;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const BATCH_EXTS = new Set(['.cmd', '.bat']);
/**
 * Escapes an argument safely when invoking a Windows `.cmd` / `.bat` shim through `cmd.exe`.
 * Native `.exe` / `.com` binaries NEVER pass through `cmd.exe` and use direct `shell: false` argv.
 */
function escapeCmdBatchArg(arg) {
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
function resolveWindowsExecutable(command, env = process.env) {
    const trimmed = command.trim();
    const hasSep = trimmed.includes('\\') || trimmed.includes('/');
    const ext = node_path_1.default.extname(trimmed).toLowerCase();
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
        .split(node_path_1.default.delimiter)
        .map((d) => d.trim())
        .filter(Boolean);
    const candidates = ext ? [trimmed] : pathExts.map((pe) => `${trimmed}${pe}`);
    for (const dir of pathDirs) {
        for (const name of candidates) {
            const full = node_path_1.default.join(dir, name);
            if (node_fs_1.default.existsSync(full)) {
                return {
                    resolvedPath: full,
                    isBatch: BATCH_EXTS.has(node_path_1.default.extname(full).toLowerCase()),
                };
            }
        }
    }
    return {
        resolvedPath: trimmed,
        isBatch: BATCH_EXTS.has(ext),
    };
}
function redactSensitiveArgs(args) {
    const out = [];
    for (let i = 0; i < args.length; i++) {
        out.push(args[i]);
        if (args[i].toLowerCase() === '/p' && i + 1 < args.length) {
            out.push('***');
            i++;
        }
    }
    return out;
}
function runProcess(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const isWindows = process.platform === 'win32';
        const cwd = options.cwd || process.cwd();
        const env = { ...process.env, ...options.env };
        let proc;
        if (isWindows) {
            const resolved = resolveWindowsExecutable(command, env);
            if (resolved.isBatch) {
                const cmdLine = [
                    escapeCmdBatchArg(resolved.resolvedPath),
                    ...args.map(escapeCmdBatchArg),
                ].join(' ');
                proc = (0, node_child_process_1.spawn)(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
                    cwd,
                    env,
                    stdio: 'inherit',
                    shell: false,
                    windowsVerbatimArguments: true,
                });
            }
            else {
                proc = (0, node_child_process_1.spawn)(resolved.resolvedPath, args, {
                    cwd,
                    env,
                    stdio: 'inherit',
                    shell: false,
                });
            }
        }
        else {
            proc = (0, node_child_process_1.spawn)(command, args, {
                cwd,
                env,
                stdio: 'inherit',
                shell: false,
            });
        }
        proc.on('close', (code) => {
            if (code === 0) {
                resolve();
            }
            else {
                const safeArgs = redactSensitiveArgs(args).join(' ');
                reject(new Error(`Command '${command} ${safeArgs}' exited with code ${code}`));
            }
        });
        proc.on('error', (err) => {
            reject(err);
        });
    });
}
function tryExecOutput(command, args, cwd = process.cwd()) {
    try {
        return (0, node_child_process_1.execFileSync)(command, args, {
            cwd,
            stdio: ['ignore', 'pipe', 'ignore'],
            encoding: 'utf8',
        }).trim();
    }
    catch {
        return null;
    }
}
/**
 * Splits a shell-style command line into executable and argument tokens,
 * preserving spaces inside single or double quotes.
 */
function splitCommandLine(commandLine) {
    const args = [];
    let current = '';
    let quote = null;
    let hasToken = false;
    for (let i = 0; i < commandLine.length; i++) {
        const ch = commandLine[i];
        if (quote) {
            if (ch === quote) {
                quote = null;
            }
            else {
                current += ch;
            }
            hasToken = true;
        }
        else if (ch === '"' || ch === "'") {
            quote = ch;
            hasToken = true;
        }
        else if (/\s/.test(ch)) {
            if (hasToken) {
                args.push(current);
                current = '';
                hasToken = false;
            }
        }
        else {
            current += ch;
            hasToken = true;
        }
    }
    if (hasToken) {
        args.push(current);
    }
    return args;
}
