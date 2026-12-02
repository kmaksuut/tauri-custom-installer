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
/**
 * Splits a shell-style command line into executable and argument tokens,
 * preserving spaces inside single or double quotes.
 */
export declare function splitCommandLine(commandLine: string): string[];
