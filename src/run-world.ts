// Opens one world for one run: config, local state, run lock, router client and fresh backend adapters.
// Shared by the command line and the HTTP server so both run worlds the same way. Adapters are created
// per call so a failed login check is never cached across runs.
import path from 'node:path';
import {createAgentCliAdapter} from './adapters/agent-cli.ts';
import {createClaudeAdapter} from './adapters/claude.ts';
import {createCodexAdapter} from './adapters/codex.ts';
import type {Adapter} from './adapters/common.ts';
import {subscriptionAdapter} from './adapters/profiles.ts';
import {loadConfig} from './config.ts';
import {createRouterClient} from './router-client.ts';
import {run, type Output} from './runner.ts';
import {openState, type State} from './state.ts';

export type AdapterFactory = (state: State) => Record<string, Adapter>;
const realAdapters: AdapterFactory = state => ({
  claude: subscriptionAdapter('claude', state.workdir, createClaudeAdapter),
  codex: subscriptionAdapter('codex', state.workdir, createCodexAdapter),
  'agent-cli': createAgentCliAdapter({dir: path.join(state.dir, 'agent-cli')}),
});

// How the command line and chat print a run: agent messages and the final answer on stdout; notices,
// "is working" lines and AGENT_WORLD_RUNNER_DEBUG output on stderr.
export const terminalOutput = (): Output => ({
  message: (agent, label, text) => process.stdout.write(`\n@${agent} (${label}):\n${text.trim()}\n`),
  notice: text => process.stderr.write(`notice: ${text}\n`),
  working: (agent, label) => process.stderr.write(`… @${agent} (${label}) is working\n`),
  debug: text => { if (process.env.AGENT_WORLD_RUNNER_DEBUG === '1') process.stderr.write(`debug: ${text}\n`); },
  final: text => process.stdout.write(`\n== done ==\n${text.trim()}\n`),
});

// Throws ConfigError or LockError before anything runs; the caller must call release().
export function openWorld(dir: string, options: {adapters?: AdapterFactory; resumeMatchingMessage?: boolean; chatId?: string} = {}) {
  const config = loadConfig(dir), state = openState(dir, options.chatId);
  const release = state.acquireLock();
  const router = createRouterClient(dir, state.routerStatePath);
  return {
    config, release,
    run: (message: string, output: Output, signal?: AbortSignal) => run({config, state, router, output, message, signal,
      resumeMatchingMessage: options.resumeMatchingMessage, timeoutMs: Number(process.env.AGENT_WORLD_RUNNER_TURN_TIMEOUT_MS) || undefined,
      adapters: (options.adapters || realAdapters)(state)}),
    async reset() { await router.reset(); state.clearInflight(); },
  };
}
