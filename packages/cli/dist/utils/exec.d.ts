export interface ExecOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
}
export interface ResolvedWindowsCommand {
    resolvedPath: string;
    isBatch: boolean;
}
/**
 * Escapes an argument safely when invoking a Windows `.cmd` / `.bat` shim through `cmd.exe`.
 * Native `.exe` / `.com` binaries NEVER pass through `cmd.exe` and use direct `shell: false` argv.
 */
export declare function escapeCmdBatchArg(arg: string): string;
/**
 * Resolves a command name on Windows against `PATH` and `PATHEXT` so native `.exe`/`.com`
 * executables can be spawned directly with `shell: false` (eliminating `cmd.exe` injection risks).
 */
export declare function resolveWindowsExecutable(command: string, env?: NodeJS.ProcessEnv): ResolvedWindowsCommand;
export declare function runProcess(command: string, args: string[], options?: ExecOptions): Promise<void>;
export declare function tryExecOutput(command: string, args: string[], cwd?: string): string | null;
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
export declare function resolveTauriCliCommand(searchDirs?: string[]): ResolvedTauriCli | null;
/**
 * Splits a shell-style command line into executable and argument tokens,
 * preserving spaces inside single or double quotes.
 */
export declare function splitCommandLine(commandLine: string): string[];
