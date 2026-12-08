#!/usr/bin/env node
// llm-router command: run an agent-world world's workflow with agents on Claude, Codex or Ollama sessions.
//   llm-router [--world <dir>] "<message>"   send a message and run until the router settles
//   llm-router [--world <dir>] --reset       clear the router's run state and saved turns (keeps sessions)
import path from 'node:path';
import {createClaudeAdapter} from './adapters/claude.ts';
import {createCodexAdapter} from './adapters/codex.ts';
import {killAll} from './adapters/common.ts';
import {createOllamaAdapter} from './adapters/ollama.ts';
import {loadConfig} from './config.ts';
import {createRouterClient} from './router-client.ts';
import {run, type Output} from './runner.ts';
import {openState} from './state.ts';

const usage = 'usage: llm-router [--world <dir>] "<message>" | llm-router [--world <dir>] --reset';

async function main(argv: string[]): Promise<number> {
  let world = process.cwd(), reset = false;
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--world') world = path.resolve(argv[++i] || '.');
    else if (argv[i] === '--reset') reset = true;
    else if (argv[i] === '--help' || argv[i] === '-h') { console.log(usage); return 0; }
    else words.push(argv[i]);
  }
  const message = words.join(' ').trim();
  if (!reset && !message) { console.error(usage); return 1; }

  const config = loadConfig(world);
  const state = openState(world);
  const release = state.acquireLock();
  try {
    const router = createRouterClient(world, config.router);
    if (reset) {
      await router.reset();
      state.clearInflight();
      console.error('notice: router run state and saved turns cleared; agent sessions kept');
      return 0;
    }
    const output: Output = {
      message: (agent, label, text) => process.stdout.write(`\n@${agent} (${label}):\n${text.trim()}\n`),
      notice: text => process.stderr.write(`notice: ${text}\n`),
      debug: text => { if (process.env.LLM_ROUTER_DEBUG === '1') process.stderr.write(`debug: ${text}\n`); },
      final: text => process.stdout.write(`\n== done ==\n${text.trim()}\n`),
    };
    const controller = new AbortController();
    const onSigint = () => { process.stderr.write('notice: interrupted; unfinished turns resume on the next run\n'); controller.abort(); killAll(); };
    process.once('SIGINT', onSigint);
    try {
      return await run({config, state, router, output, message, signal: controller.signal,
        timeoutMs: Number(process.env.LLM_ROUTER_TURN_TIMEOUT_MS) || undefined,
        adapters: {
          claude: createClaudeAdapter({workdir: state.workdir}),
          codex: createCodexAdapter({workdir: state.workdir}),
          ollama: createOllamaAdapter({historyDir: state.ollamaDir}),
        }});
    } finally { process.off('SIGINT', onSigint); }
  } finally { release(); }
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; },
  error => { process.stderr.write(`error: ${(error as Error).message}\n`); process.exitCode = 1; });
