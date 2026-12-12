// Shared adapter contract and isolated CLI process handling for the backends.
// CLIs get an allowlisted environment, so API keys reach only the backend given one explicitly (agent-cli)
// and Claude Code and Codex stay on subscriptions.
import {spawn, type ChildProcess} from 'node:child_process';
import type {AgentConfig} from '../config.ts';

export type SendInput = {id: string; sessionId?: string; profile?: 'runner'; systemPrompt: string; text: string; agent: AgentConfig; timeoutMs: number; signal?: AbortSignal;
  notice?: (text: string) => void};
export type SendOutput = {sessionId: string; profile?: 'runner'; text: string; model: string};
export type Adapter = {send(input: SendInput): Promise<SendOutput>};

export class SessionLost extends Error { constructor() { super('SESSION_LOST'); } }
export class BackendError extends Error {}

const allowed = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'];
export function cliEnvironment(source: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {...Object.fromEntries(allowed.filter(name => source[name]).map(name => [name, source[name]])), ...extra};
}

const running = new Set<ChildProcess>();
export function killGroup(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
}
export function killAll() { for (const child of running) killGroup(child); }

// Starts a CLI in its own process group. Never forward raw stderr, which may contain credentials.
export function startCli(bin: string, args: string[], options: {cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal; onFail: (error: Error) => void}) {
  const child = spawn(bin, args, {cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true});
  running.add(child);
  let bytes = 0;
  const fail = (error: Error) => { options.onFail(error); killGroup(child); };
  const budget = (chunk: Buffer) => { bytes += chunk.length; if (bytes > 32 * 1024 * 1024) fail(new BackendError('OUTPUT_LIMIT')); };
  child.stdout!.on('data', budget); child.stderr!.on('data', budget);
  child.once('error', () => fail(new BackendError('CLI_UNAVAILABLE')));
  child.stdin!.on('error', () => undefined);
  const timer = setTimeout(() => fail(new BackendError('TIMEOUT')), options.timeoutMs);
  const onAbort = () => fail(new BackendError('CANCELLED'));
  options.signal?.addEventListener('abort', onAbort, {once: true});
  if (options.signal?.aborted) onAbort();
  const closed = new Promise<number | null>(resolve => child.once('close', code => {
    clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort); running.delete(child); resolve(code);
  }));
  return {child, closed};
}
