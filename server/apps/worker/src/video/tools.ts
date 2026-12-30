import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * ffprobe and ffmpeg as child processes: started without a shell (the
 * arguments are an array, never a command line), with an environment that
 * holds only PATH (no secret of the worker reaches them), stdin closed, and
 * killed (SIGKILL) when they run longer than the limit. stdout is kept up to
 * its own limit (ffprobe's JSON), stderr up to 64 KB for the log.
 */

export const TOOL_TIMEOUT_MS = 60_000;
export const TOOL_STDERR_MAX_BYTES = 64 * 1024;
const TOOL_STDOUT_MAX_BYTES = 1024 * 1024;

export interface ToolResult {
  stdout: string;
  stderr: string;
}

/** The tool ran and failed: a non-zero exit, a signal, or more output than kept. */
export class ToolFailedError extends Error {
  readonly tool: string;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;

  constructor(tool: string, code: number | null, signal: NodeJS.Signals | null, stderr: string, message?: string) {
    super(message ?? `${tool} failed (${code === null ? `signal ${signal ?? 'unknown'}` : `exit ${code}`})`);
    this.name = 'ToolFailedError';
    this.tool = tool;
    this.code = code;
    this.signal = signal;
    this.stderr = stderr;
  }
}

/** The tool ran past its time and was killed. */
export class ToolTimeoutError extends ToolFailedError {
  constructor(tool: string, timeoutMs: number, stderr: string) {
    super(tool, null, 'SIGKILL', stderr, `${tool} killed after ${timeoutMs} ms`);
    this.name = 'ToolTimeoutError';
  }
}

/** Runs `fn` with a fresh private directory for the tools' files, removed afterwards whatever `fn` does. */
export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  // Named after the process, for the case that it is killed first: see removeLeftTempDirs().
  const dir = await mkdtemp(join(tmpdir(), `pv-${process.pid}-`));
  try {
    await chmod(dir, 0o700);
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Removes the directories of processes that were killed while they worked:
 * what a person filmed does not stay on the worker's disk. Those of a process
 * that still runs are left alone. Called before this process makes its first:
 * one named after it is an earlier process's (a container starts again with
 * the same numbers).
 */
export async function removeLeftTempDirs(): Promise<void> {
  const root = tmpdir();
  for (const name of await readdir(root)) {
    const pid = Number(/^pv-(\d+)-/.exec(name)?.[1] ?? 0);
    if (pid === 0 || (pid !== process.pid && isRunning(pid))) continue;
    await rm(join(root, name), { recursive: true, force: true });
  }
}

export interface ToolOptions {
  timeoutMs?: number | undefined;
  stdoutMaxBytes?: number | undefined;
  cwd?: string | undefined;
}

/** Collects a stream up to `max` bytes; `over` is set once more arrived. */
function collector(max: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  return {
    push(chunk: Buffer) {
      if (size >= max) {
        over = true;
        return;
      }
      const room = max - size;
      if (chunk.length > room) over = true;
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
      chunks.push(kept);
      size += kept.length;
    },
    text: () => Buffer.concat(chunks).toString('utf8'),
    get over() {
      return over;
    },
  };
}

/**
 * Runs `command` with `args` and resolves with its output when it exits 0.
 * A failure to start (the binary missing) rejects with the spawn error; a
 * non-zero exit or more stdout than allowed with ToolFailedError; the time
 * limit with ToolTimeoutError.
 */
export function runTool(command: 'ffmpeg' | 'ffprobe', args: readonly string[], options: ToolOptions = {}): Promise<ToolResult> {
  const timeoutMs = options.timeoutMs ?? TOOL_TIMEOUT_MS;
  const stdout = collector(options.stdoutMaxBytes ?? TOOL_STDOUT_MAX_BYTES);
  const stderr = collector(TOOL_STDERR_MAX_BYTES);
  return new Promise<ToolResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin' },
      cwd: options.cwd,
      windowsHide: true,
    });
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref();
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      // A tool writing more than its caller reads is stopped.
      if (stdout.over) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => settle(() => reject(error)));
    child.on('close', (code, signal) =>
      settle(() => {
        if (timedOut) reject(new ToolTimeoutError(command, timeoutMs, stderr.text()));
        else if (stdout.over) reject(new ToolFailedError(command, code, signal, stderr.text(), `${command} wrote more output than allowed`));
        else if (code !== 0) reject(new ToolFailedError(command, code, signal, stderr.text()));
        else resolve({ stdout: stdout.text(), stderr: stderr.text() });
      }),
    );
  });
}
