#!/usr/bin/env node
// llm-router command: run an agent-world world's workflow with agents on Claude, Codex or Ollama sessions.
//   llm-router [--world <dir>] "<message>"   send a message and run until the router settles
//   llm-router [--world <dir>] --reset       clear the router's run state and saved turns (keeps sessions)
//   llm-router serve --world <dir> [--world <dir> …] [--port <n>]   OpenAI-compatible endpoint on 127.0.0.1
import path from 'node:path';
import {killAll} from './adapters/common.ts';
import {openWorld} from './run-world.ts';
import type {Output} from './runner.ts';
import {startServer} from './server.ts';

const usage = 'usage: llm-router [--world <dir>] "<message>" | llm-router [--world <dir>] --reset\n' +
  '       llm-router serve --world <dir> [--world <dir> ...] [--port <n>]';

async function serve(argv: string[]): Promise<number> {
  const worlds: string[] = [];
  let port = 8787;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--world') worlds.push(path.resolve(argv[++i] || '.'));
    else if (argv[i] === '--port') port = /^\d+$/.test(argv[++i] || '') ? Number(argv[i]) : NaN;
    else { console.error(usage); return 1; }
  }
  if (!worlds.length || !Number.isInteger(port) || port < 0 || port > 65535) { console.error(usage); return 1; }
  const apiKey = process.env.LLM_ROUTER_API_KEY || undefined;
  const server = await startServer({worlds, port, apiKey});
  console.error(`llm-router serving ${server.models.join(', ')} at http://127.0.0.1:${server.port}/v1`);
  if (!apiKey) console.error('warning: LLM_ROUTER_API_KEY is not set; any local process (including Docker containers) can use your subscriptions');
  // The first SIGINT/SIGTERM shuts down cleanly; a second one exits at once.
  return new Promise(resolve => {
    let stopping = false;
    const stop = () => {
      if (stopping) process.exit(130);
      stopping = true;
      console.error('notice: shutting down; unfinished turns resume on the next request');
      server.close().then(() => resolve(0));
    };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  });
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === 'serve' && (argv.length === 1 || argv[1].startsWith('--'))) return serve(argv.slice(1));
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

  const opened = openWorld(world);
  try {
    if (reset) {
      await opened.reset();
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
    try { return await opened.run(message, output, controller.signal); }
    finally { process.off('SIGINT', onSigint); }
  } finally { opened.release(); }
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; },
  error => { process.stderr.write(`error: ${(error as Error).message}\n`); process.exitCode = 1; });
