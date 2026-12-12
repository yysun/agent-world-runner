#!/usr/bin/env node
// agent-world command: run an agent-world world's workflow with agents on Claude Code, Codex or agent-cli sessions.
// The command word is the first argument that is not an option or an option's value, so `--world`
// may come first. A lone word that looks like a mistyped command (`server`, `chats`) is refused rather
// than sent to the agents as a message, because sending it spends real model turns.
import path from 'node:path';
import {version} from './version.ts';
import {killAll} from './adapters/common.ts';
import {chat} from './chat.ts';
import {init} from './init.ts';
import {openWorld, terminalOutput} from './run-world.ts';
import {startServer} from './server.ts';
import {patterns} from './templates/patterns.ts';

const usage = `usage:
  agent-world [--world <dir>] "<message>"          send a message and run until the workflow settles
  agent-world [--world <dir>] --reset              clear the router's run state and saved turns (keeps sessions)
  agent-world chat [--world <dir>]                 talk to a world, one message per line
  agent-world init <pattern> [--dir <dir>]         create a world from a workflow pattern (run without one to list them)
  agent-world serve --world <dir> [--world <dir> ...] [--port <n>]   OpenAI-compatible endpoint on 127.0.0.1
  agent-world --version                            show the installed version
  agent-world help                                 show this help`;
const valued = new Set(['--world', '--port', '--dir']);

function fail(): number { console.error(usage); return 1; }

// Splits arguments into options (each allowed at most as the command permits) and plain words.
function parse(argv: string[], allowed: string[]) {
  const options: Record<string, string[]> = {}, words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-') || arg === '-') { words.push(arg); continue; }
    if (!allowed.includes(arg)) return undefined;
    (options[arg] ||= []).push(valued.has(arg) ? argv[++i] ?? '' : '');
  }
  return {options, words};
}

function distance(a: string, b: string): number {
  let row = Array.from({length: b.length + 1}, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// One letter away, or two when both the word and the command have five letters or more (so `test`
// is not taken for `reset`).
function nearMiss(word: string, rest: string[]): string | undefined {
  if (!/^[a-z-]+$/i.test(word) || !(rest.length === 0 || (rest.length === 1 && Object.hasOwn(patterns, rest[0])))) return undefined;
  return ['serve', 'chat', 'init', 'reset'].find(command => {
    const d = distance(word.toLowerCase(), command);
    return d <= 1 || (d === 2 && word.length >= 5 && command.length >= 5);
  });
}

async function serve(argv: string[]): Promise<number> {
  const parsed = parse(argv, ['--world', '--port']);
  const portArg = parsed?.options['--port']?.at(-1) ?? '8787', port = Number(portArg);
  const worlds = (parsed?.options['--world'] || []).map(dir => path.resolve(dir || '.'));
  if (!parsed || parsed.words.length || !worlds.length || !/^\d+$/.test(portArg) || port > 65535) return fail();
  const server = await startServer({worlds, port});
  console.error(`agent-world serving ${server.models.join(', ')} at http://127.0.0.1:${server.port}/v1`);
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

async function runMessage(argv: string[]): Promise<number> {
  const parsed = parse(argv, ['--world', '--reset', '--help', '-h']);
  if (!parsed || (parsed.options['--world']?.length ?? 0) > 1) return fail();
  if (parsed.options['--help'] || parsed.options['-h']) { console.log(usage); return 0; }
  const reset = Boolean(parsed.options['--reset']), message = parsed.words.join(' ').trim();
  if (!reset && !message) return fail();
  const miss = parsed.words.length && nearMiss(parsed.words[0], parsed.words.slice(1));
  if (!reset && miss) {
    console.error(`unknown command "${parsed.words[0]}"; did you mean "${miss === 'reset' ? '--reset' : miss}"? To send it to the agents, write a longer message.`);
    return 1;
  }
  const opened = openWorld(path.resolve(parsed.options['--world']?.[0] || '.'));
  try {
    if (reset) {
      await opened.reset();
      console.error('notice: router run state and saved turns cleared; agent sessions kept');
      return 0;
    }
    const controller = new AbortController();
    const onSigint = () => { process.stderr.write('notice: interrupted; unfinished turns resume on the next run\n'); controller.abort(); killAll(); };
    process.once('SIGINT', onSigint);
    try { return await opened.run(message, terminalOutput(), controller.signal); }
    finally { process.off('SIGINT', onSigint); }
  } finally { opened.release(); }
}

async function main(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) { console.log(version); return 0; }
  if (!argv.length) { console.log(usage); return 0; }
  let index = -1;
  for (let i = 0; i < argv.length && index < 0; i++) {
    if (valued.has(argv[i])) i++;
    else if (!argv[i].startsWith('-')) index = i;
  }
  const word = argv[index], rest = index < 0 ? argv : [...argv.slice(0, index), ...argv.slice(index + 1)];
  if (word === 'help' || (index >= 0 && ['serve', 'chat', 'init'].includes(word) && (rest.includes('--help') || rest.includes('-h')))) { console.log(usage); return 0; }
  if (word === 'serve') return serve(rest);
  if (word === 'chat') {
    const parsed = parse(rest, ['--world']);
    if (!parsed || parsed.words.length || (parsed.options['--world']?.length ?? 0) > 1) return fail();
    return chat(path.resolve(parsed.options['--world']?.[0] || '.'));
  }
  if (word === 'init') {
    const parsed = parse(rest, ['--dir']);
    if (!parsed || parsed.words.length > 1 || (parsed.options['--dir']?.length ?? 0) > 1) return fail();
    return init(parsed.words[0], parsed.options['--dir']?.[0] || '.');
  }
  return runMessage(argv);
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; },
  error => { process.stderr.write(`error: ${(error as Error).message}\n`); process.exitCode = 1; });
