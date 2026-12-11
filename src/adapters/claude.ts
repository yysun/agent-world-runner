// Claude subscription backend: Claude Code in --print mode, text-only, with a resumable session.
// Adapted from shiqu-docker's claude-runner: fails closed unless the login is a claude.ai subscription.
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {BackendError, SessionLost, cliEnvironment, startCli, type Adapter} from './common.ts';

const isolation = ['--safe-mode', '--setting-sources', '', '--settings', JSON.stringify({forceLoginMethod: 'claudeai', disableAllHooks: true})];
const flags = ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--print', '--output-format', 'stream-json', '--verbose',
  '--tools', '', '--disable-slash-commands', '--no-chrome', '--permission-mode', 'dontAsk'];

export function createClaudeAdapter(options: {workdir: string; env?: NodeJS.ProcessEnv}): Adapter {
  const source = options.env || process.env, bin = source.CLAUDE_BIN || 'claude';
  const env = cliEnvironment(source, {CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'});
  let auth: Promise<void> | undefined;

  // With onLine, stdout is stream-json (one object per line); without it, stdout is collected whole.
  function run(args: string[], input: string, timeoutMs: number, onLine?: (message: any) => void, signal?: AbortSignal) {
    let failure: Error | undefined, stdout = '';
    const {child, closed} = startCli(bin, args, {cwd: options.workdir, env, timeoutMs, signal, onFail: error => { failure ??= error; }});
    if (onLine) createInterface({input: child.stdout!}).on('line', line => {
      if (failure || !line.trim()) return;
      try { onLine(JSON.parse(line)); } catch (error) { failure ??= error instanceof BackendError || error instanceof SessionLost ? error : new BackendError('INVALID_PROTOCOL'); child.kill(); }
    });
    else child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stdin!.end(input);
    return closed.then(code => { if (failure) throw failure; return {code, stdout}; });
  }

  // `claude auth status` prints indented, multi-line JSON.
  async function checkAuth() {
    const {code, stdout} = await run([...isolation, 'auth', 'status'], '', 15000);
    let status: any;
    try { status = JSON.parse(stdout); } catch { throw new BackendError('INVALID_PROTOCOL'); }
    if (!status?.loggedIn) throw new BackendError('CLAUDE_LOGIN_REQUIRED');
    if (code !== 0 || status.authMethod !== 'claude.ai' || status.apiProvider !== 'firstParty') throw new BackendError('CLAUDE_SUBSCRIPTION_REQUIRED');
  }

  return {
    async send(input) {
      await (auth ??= checkAuth());
      const sessionId = input.sessionId || randomUUID();
      const folder = mkdtempSync(path.join(tmpdir(), 'agent-world-runner-claude-'));
      try {
        const promptFile = path.join(folder, 'system.txt');
        writeFileSync(promptFile, input.systemPrompt, {mode: 0o600});
        const args = [...isolation, ...flags, '--system-prompt-file', promptFile,
          ...(input.agent.model ? ['--model', input.agent.model] : []), ...(input.sessionId ? ['--resume', sessionId] : ['--session-id', sessionId])];
        let initialized = false, model = '', answer = '', result: any;
        const {code} = await run(args, input.text, input.timeoutMs, message => {
          if (message.type === 'system' && message.subtype === 'init') {
            if ((message.tools || []).length || (message.mcp_servers || []).length) throw new BackendError('UNSAFE_CONFIGURATION');
            initialized = true;
          }
          if (message.type === 'assistant') {
            if (message.error) throw new BackendError(message.error === 'rate_limit' ? 'RATE_LIMITED' : message.error === 'authentication_failed' ? 'CLAUDE_LOGIN_REQUIRED' : 'GENERATION_FAILED');
            model = message.message?.model || model;
            for (const block of message.message?.content || []) {
              if (block.type === 'tool_use') throw new BackendError('UNEXPECTED_TOOL');
              if (block.type === 'text') answer += block.text;
            }
          }
          if (message.type === 'result') result = message;
        }, input.signal);
        // Probe-recorded shape for a session that no longer exists (Claude Code 2.1.332).
        if (input.sessionId && !initialized && (result?.errors || []).some((e: string) => /^No conversation found with session ID/.test(e))) throw new SessionLost();
        if (code !== 0 || !initialized || !result || result.is_error || result.subtype !== 'success') throw new BackendError('GENERATION_FAILED');
        const text = typeof result.result === 'string' && result.result ? result.result : answer;
        if (!text) throw new BackendError('EMPTY_OUTPUT');
        return {sessionId, text, model: model || input.agent.model || 'claude'};
      } finally { rmSync(folder, {recursive: true, force: true}); }
    },
  };
}
