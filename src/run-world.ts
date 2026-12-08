// Opens one world for one run: config, local state, run lock, router client and fresh backend adapters.
// Shared by the command line and the HTTP server so both run worlds the same way. Adapters are created
// per call so a failed login check is never cached across runs.
import {createClaudeAdapter} from './adapters/claude.ts';
import {createCodexAdapter} from './adapters/codex.ts';
import type {Adapter} from './adapters/common.ts';
import {createOllamaAdapter} from './adapters/ollama.ts';
import {loadConfig} from './config.ts';
import {createRouterClient} from './router-client.ts';
import {run, type Output} from './runner.ts';
import {openState, type State} from './state.ts';

export type AdapterFactory = (state: State) => Record<string, Adapter>;
const realAdapters: AdapterFactory = state => ({
  claude: createClaudeAdapter({workdir: state.workdir}),
  codex: createCodexAdapter({workdir: state.workdir}),
  ollama: createOllamaAdapter({historyDir: state.ollamaDir}),
});

// Throws ConfigError or LockError before anything runs; the caller must call release().
export function openWorld(dir: string, options: {adapters?: AdapterFactory} = {}) {
  const config = loadConfig(dir), state = openState(dir);
  const release = state.acquireLock();
  const router = createRouterClient(dir, config.router);
  return {
    config, release,
    run: (message: string, output: Output, signal?: AbortSignal) => run({config, state, router, output, message, signal,
      timeoutMs: Number(process.env.LLM_ROUTER_TURN_TIMEOUT_MS) || undefined, adapters: (options.adapters || realAdapters)(state)}),
    async reset() { await router.reset(); state.clearInflight(); },
  };
}
