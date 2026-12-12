// ChatGPT subscription backend: one `codex app-server` process per turn over its stdio JSON-RPC protocol.
// Adapted from shiqu-docker's codex-runner: ChatGPT login only, every tool feature off, persisted threads.
import {version} from '../version.ts';
import {createInterface} from 'node:readline';
import {stripVTControlCharacters} from 'node:util';
import {BackendError, SessionLost, cliEnvironment, killGroup, startCli, type Adapter} from './common.ts';

const disabled = ['shell_tool', 'unified_exec', 'view_image', 'browser_use', 'computer_use', 'plugins', 'remote_plugin', 'apps', 'hooks',
  'multi_agent', 'code_mode', 'code_mode_only', 'code_mode_tool_search', 'tool_suggest', 'image_generation'];
const toolItems = ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration', 'collabAgentToolCall'];
const args = ['app-server', '--listen', 'stdio://', '-c', 'web_search="disabled"', '-c', 'features.skip_host_skill_discovery=true',
  ...disabled.flatMap(feature => ['--disable', feature])];

function rateLimited(info: any): boolean {
  return info === 'rateLimitExceeded' || info?.responseStreamDisconnected?.httpStatusCode === 429
    || info?.responseStreamConnectionFailed?.httpStatusCode === 429 || info?.responseTooManyFailedAttempts?.httpStatusCode === 429
    || info?.httpConnectionFailed?.httpStatusCode === 429;
}

function retryNotice(attempt: string, delayMs: number | undefined, deadline: number) {
  const prefix = 'Codex rate limit (HTTP 429).';
  if (delayMs === undefined) return `${prefix} Automatic retry${attempt} pending. Codex gave no retry time.`;
  const retryAt = Date.now() + delayMs;
  const clock = (at: number) => new Date(at).toLocaleTimeString('en-US', {hour12: false, timeZoneName: 'short'});
  if (retryAt >= deadline) return `${prefix} Retry scheduled for ${clock(retryAt)}, after the turn timeout at ${clock(deadline)}.`;
  const seconds = Math.ceil(delayMs / 1000);
  const wait = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${prefix} Automatic retry${attempt} at ${clock(retryAt)} (in ${wait}).`;
}

export function createCodexAdapter(options: {workdir: string; env?: NodeJS.ProcessEnv}): Adapter {
  const source = options.env || process.env, bin = source.CODEX_BIN || 'codex';
  const env = cliEnvironment(source, {RUST_LOG: 'codex_core::responses_retry=warn'});

  return {
    send(input) {
      return new Promise((resolve, reject) => {
        let settled = false, sequence = 0, threadId = '', model = '', answer = '';
        const deadline = Date.now() + input.timeoutMs;
        const delays = new Map<string, number>();
        const reported = new Set<string>();
        const pending = new Map<number, {resolve: (value: any) => void; reject: (error: any) => void}>();
        let early: Error | undefined;
        const finish = (error?: Error, value?: any) => {
          if (!started) { early ??= error; return; }
          if (settled) return; settled = true;
          for (const call of pending.values()) call.reject(error || new BackendError('PROCESS_EXIT'));
          // Close stdin so a persisted thread is flushed; kill at once on failure, or if it does not exit.
          const timer = setTimeout(() => killGroup(child), error ? 0 : 10000);
          child.stdin!.end();
          closed.then(() => { clearTimeout(timer); if (error) reject(error); else resolve(value); });
        };
        let started = false;
        const {child, closed} = startCli(bin, args, {cwd: options.workdir, env, timeoutMs: input.timeoutMs, signal: input.signal, onFail: error => finish(error)});
        started = true;
        if (early) { finish(early); return; }
        closed.then(() => finish(new BackendError('PROCESS_EXIT')));
        // Codex 0.174 puts the HTTP status on stdout and the backoff on stderr.
        // Keep only timing data for the matching turn and attempt, never diagnostic text.
        createInterface({input: child.stderr!}).on('line', line => {
          const match = /codex_core::responses_retry: .*retrying sampling request \((\d+\/\d+) in ([\d.]+)(ms|s)\).*?turn_id=([\w-]+)/.exec(stripVTControlCharacters(line));
          if (!match) return;
          const [, attempt, amount, unit, turnId] = match;
          const ms = Number(amount) * (unit === 's' ? 1000 : 1);
          if (Number.isFinite(ms)) delays.set(`${turnId}:${attempt}`, ms);
        });
        const send = (message: object) => { if (!settled) child.stdin!.write(JSON.stringify(message) + '\n'); };
        const call = (method: string, params: object = {}) => new Promise<any>((ok, fail) => {
          const id = ++sequence; pending.set(id, {resolve: ok, reject: fail}); send({id, method, params});
        });
        createInterface({input: child.stdout!}).on('line', line => {
          let message: any;
          try { message = JSON.parse(line); } catch { finish(new BackendError('INVALID_PROTOCOL')); return; }
          if (message.id !== undefined && pending.has(message.id)) {
            const call = pending.get(message.id)!; pending.delete(message.id);
            if (message.error) call.reject(message.error); else call.resolve(message.result);
            return;
          }
          if (message.id !== undefined) { send({id: message.id, error: {code: -32601, message: 'Interactive requests are disabled'}}); return; }
          if (message.params?.threadId && message.params.threadId !== threadId) return;
          if (message.method === 'error' && message.params?.willRetry && rateLimited(message.params.error?.codexErrorInfo)) {
            const attempt = /\b\d+\/\d+\b/.exec(message.params.error.message)?.[0];
            const key = `${message.params.turnId}:${attempt}`;
            if (reported.has(key)) return;
            reported.add(key);
            // Either pipe can arrive first. Allow a short window for the diagnostic.
            const notify = () => {
              if (!settled) input.notice?.(retryNotice(attempt ? ' ' + attempt : '', delays.get(key), deadline));
            };
            if (delays.has(key)) notify();
            else setTimeout(notify, 100).unref();
            return;
          }
          const item = message.params?.item;
          if ((message.method === 'item/started' || message.method === 'item/completed') && toolItems.includes(item?.type)) { finish(new BackendError('UNEXPECTED_TOOL')); return; }
          if (message.method === 'item/completed' && item?.type === 'agentMessage') answer = item.text || '';
          if (message.method === 'turn/completed') {
            const turn = message.params.turn;
            if (rateLimited(turn?.error?.codexErrorInfo)) {
              finish(new BackendError('Codex rate limit (HTTP 429). Automatic retries ended. Retry this message later.'));
            } else if (turn?.error?.codexErrorInfo === 'modelNotFound' || turn?.error?.codexErrorInfo === 'model_not_found') {
              finish(new BackendError(`MODEL_NOT_FOUND: Codex cannot use ${model} with this account. Check the agent's model setting.`));
            } else if (turn?.status !== 'completed') finish(new BackendError('GENERATION_FAILED'));
            else if (!answer) finish(new BackendError('EMPTY_OUTPUT'));
            else finish(undefined, {sessionId: threadId, text: answer, model});
          }
        });
        void (async () => {
          await call('initialize', {clientInfo: {name: 'agent_world_runner', version}});
          send({method: 'initialized', params: {}});
          const account = await call('account/read', {refreshToken: false});
          if (account.account?.type !== 'chatgpt') throw new BackendError('CHATGPT_LOGIN_REQUIRED');
          const config = await call('config/read', {});
          if (disabled.some(feature => config.config?.features?.[feature] !== false)) throw new BackendError('UNSAFE_CONFIGURATION');
          const servers = Object.keys(config.config?.mcp_servers || {});
          const isolation = {cwd: options.workdir, approvalPolicy: 'never', sandbox: 'read-only', modelProvider: 'openai',
            ...(input.agent.model ? {model: input.agent.model} : {}),
            config: {forced_login_method: 'chatgpt', mcp_servers: Object.fromEntries(servers.map(name => [name, {enabled: false}]))}};
          // Codex applies its configured model on both start and resume. Override an
          // inherited model only when the complete account catalog rules it out.
          const inherited = config.config?.model;
          if (!input.agent.model && inherited) {
            const catalog = await call('model/list', {limit: 100});
            if (!catalog.nextCursor && !catalog.data.some((m: any) => m.model === inherited || m.id === inherited)) {
              const fallback = catalog.data.find((m: any) => m.isDefault);
              if (fallback) isolation.model = fallback.model;
            }
          }
          let thread: any;
          if (input.sessionId) {
            try { thread = await call('thread/resume', {...isolation, threadId: input.sessionId, excludeTurns: true}); }
            // Probe-recorded shape for a thread that no longer exists (codex-cli 0.174.0).
            catch (error: any) {
              if (/^no rollout found for thread id/.test(error?.message || '')) throw new SessionLost();
              if (error?.message === `thread ${input.sessionId} already has an active writer`) {
                throw new BackendError('CODEX_THREAD_BUSY: another Codex process has this thread open. Close it and retry.');
              }
              throw new BackendError('RESUME_FAILED');
            }
          } else {
            thread = await call('thread/start', {...isolation, ephemeral: false, developerInstructions: input.systemPrompt});
          }
          if (thread.modelProvider !== 'openai') throw new BackendError('UNSAFE_CONFIGURATION');
          threadId = thread.thread.id; model = thread.model || '';
          const scoped = await call('mcpServerStatus/list', {threadId});
          if (scoped.nextCursor || scoped.data?.some((s: any) => Object.keys(s.tools || {}).length || s.resources?.length || s.resourceTemplates?.length)) throw new BackendError('UNSAFE_CONFIGURATION');
          await call('turn/start', {threadId, input: [{type: 'text', text: input.text, text_elements: []}]});
        })().catch(error => finish(error instanceof BackendError || error instanceof SessionLost ? error : new BackendError('PROTOCOL_ERROR')));
      });
    },
  };
}
