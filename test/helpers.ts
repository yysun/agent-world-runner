// Test helpers: temp copies of fixture worlds wired to the real agent-world-skill router, and
// scripted fake backends that identify the agent from its system prompt ("You are @<id>").
import {chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BackendError, SessionLost, type Adapter, type SendInput} from '../src/adapters/common.ts';
import {loadConfig} from '../src/config.ts';
import {createRouterClient} from '../src/router-client.ts';
import {run, type Output} from '../src/runner.ts';
import {openState} from '../src/state.ts';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROUTER = process.env.AGENT_WORLD_ROUTER || path.resolve(repo, '../agent-world-skill/skills/agent-world/scripts/agent-world-router.js');

export function makeWorld(source: 'debate' | 'fanout', edit?: (world: any, config: any) => void): string {
  const from = source === 'debate' ? path.join(repo, 'examples/debate') : path.join(repo, 'test/fixtures/fanout');
  const dir = mkdtempSync(path.join(tmpdir(), `llm-router-${source}-`));
  // Skip run state a local run may have left in the example (gitignored), so every test starts fresh.
  cpSync(from, dir, {recursive: true, filter: file => !/[\\/](\.llm-router|handoffs)$|agent-world-state\.json$/.test(file)});
  const worldFile = path.join(dir, '.agent-world/world.json'), configFile = path.join(dir, 'llm-router.json');
  const world = JSON.parse(readFileSync(worldFile, 'utf8')), config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.router = ROUTER;
  edit?.(world, config);
  writeFileSync(worldFile, JSON.stringify(world, null, 2));
  writeFileSync(configFile, JSON.stringify(config, null, 2));
  return dir;
}

export type Call = {agent: string; sessionId?: string; text: string; systemPrompt: string; model?: string};
type Reply = string | Error | ((call: Call, n: number) => string | Error | Promise<string | Error>);

// One fake serves all providers; replies[agent] is a list consumed per call (the last entry repeats).
// `hang` names agents whose calls wait until their run is aborted, then fail as cancelled.
export function fakeBackend(replies: Record<string, Reply[]>, options: {lost?: Set<string>; delayMs?: number; hang?: Set<string>} = {}) {
  const calls: Call[] = [];
  let active = 0, maxActive = 0, sessions = 0;
  const activeByAgent = new Map<string, number>();
  let sameAgentOverlap = false;
  const adapter: Adapter = {
    async send(input: SendInput) {
      const agent = /You are @([\w-]+)/.exec(input.systemPrompt)?.[1] || '?';
      if (input.sessionId && options.lost?.has(input.sessionId)) throw new SessionLost();
      const call = {agent, sessionId: input.sessionId, text: input.text, systemPrompt: input.systemPrompt, model: input.agent.model};
      calls.push(call);
      active++; maxActive = Math.max(maxActive, active);
      activeByAgent.set(agent, (activeByAgent.get(agent) || 0) + 1);
      if (activeByAgent.get(agent)! > 1) sameAgentOverlap = true;
      try {
        if (options.hang?.has(agent)) {
          await new Promise<void>(resolve => { if (input.signal?.aborted) resolve(); else input.signal?.addEventListener('abort', () => resolve(), {once: true}); });
          throw new BackendError('CANCELLED');
        }
        if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs));
        const list = replies[agent] || ['ok <world>pass</world>'];
        const n = calls.filter(c => c.agent === agent).length - 1;
        let reply = list[Math.min(n, list.length - 1)];
        if (typeof reply === 'function') reply = await reply(call, n);
        if (reply instanceof Error) throw reply;
        return {sessionId: input.sessionId || `fake-${agent}-${++sessions}`, text: reply, model: 'fake'};
      } finally { active--; activeByAgent.set(agent, activeByAgent.get(agent)! - 1); }
    },
  };
  return {adapter, calls, stats: () => ({maxActive, sameAgentOverlap})};
}

export async function runWorld(dir: string, message: string | undefined, adapter: Adapter, wrapRouter?: (router: any) => any, signal?: AbortSignal, extra: Record<string, Adapter> = {}) {
  const config = loadConfig(dir), state = openState(dir);
  const lines: string[] = [], order: string[] = [];
  const output: Output = {
    message: (agent, _label, text) => { order.push(agent); lines.push(`@${agent}: ${text}`); },
    notice: text => lines.push(`notice: ${text}`), debug: () => undefined, final: text => lines.push(`final: ${text}`),
    working: (agent, label) => lines.push(`working: @${agent} (${label})`),
  };
  const base = createRouterClient(dir, config.router);
  const router = wrapRouter ? wrapRouter(base) : base;
  const code = await run({config, state, router, output, message, signal, adapters: {claude: adapter, codex: adapter, 'agent-cli': adapter, ...extra}});
  return {code, lines, order, text: lines.join('\n'), state};
}

export const sessionsOf = (dir: string) => JSON.parse(readFileSync(path.join(dir, '.llm-router/sessions.json'), 'utf8')).agents;

// A fake `claude` executable for full-process tests: answers `auth status` as a subscription login and
// replies per agent (read from the system prompt file). Agents listed in `hang` sleep on their first
// call only, after writing their pid to <dir>/hang.pid, so a resumed turn then completes.
export function fakeClaudeBin(replies: Record<string, string>, hang: string[] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'llm-router-fakeclaude-')), file = path.join(dir, 'claude');
  writeFileSync(file, `#!/usr/bin/env node
const fs = require('fs'), args = process.argv.slice(2), out = m => console.log(JSON.stringify(m));
if (args.includes('auth')) { console.log(JSON.stringify({loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty'}, null, 2)); process.exit(0); }
const prompt = fs.readFileSync(args[args.indexOf('--system-prompt-file') + 1], 'utf8');
const agent = (/You are @([\\w-]+)/.exec(prompt) || [])[1];
const sid = args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1];
const replies = ${JSON.stringify(replies)}, hang = ${JSON.stringify(hang)};
let input = '';
process.stdin.on('data', chunk => { input += chunk; }); process.stdin.on('end', () => {
  fs.appendFileSync(__dirname + '/calls.jsonl', JSON.stringify({agent, sid, resumed: args.includes('--resume'), input}) + '\\n');
  const hungOnce = __dirname + '/hung-' + agent;
  if (hang.includes(agent) && !fs.existsSync(hungOnce)) { fs.writeFileSync(hungOnce, ''); fs.writeFileSync(__dirname + '/hang.pid', String(process.pid)); setTimeout(() => {}, 60000); return; }
  out({type: 'system', subtype: 'init', tools: [], mcp_servers: [], session_id: sid});
  out({type: 'assistant', message: {model: 'fake-claude', content: [{type: 'text', text: replies[agent]}]}});
  out({type: 'result', subtype: 'success', is_error: false, result: replies[agent], session_id: sid});
});
`);
  chmodSync(file, 0o755);
  return file;
}

// A fake `agent-cli` with the shapes recorded by probe 1a (agent-cli 0.1.0): `chat_id=<id>` on stderr for
// --new-chat, the reply alone on stdout, `Missing chat session file: …` with exit 1 for an unknown chat.
// It keeps chats under <workspace>/.agent-world/chats/<id>/messages.jsonl and logs each call to
// <dir>/calls.jsonl (args, cwd, key-like variable names, AGENTS.md).
export function fakeAgentCliBin(mode: 'ok' | 'crash' | 'noid' | 'empty' | 'hang' = 'ok', reply = 'agent-cli reply'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'llm-router-fakeagentcli-')), file = path.join(dir, 'agent-cli');
  writeFileSync(file, `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
const mode = ${JSON.stringify(mode)}, ws = at('--workspace'), text = args.slice(args.indexOf('--') + 1).join(' '), chats = path.join(ws, '.agent-world/chats');
fs.appendFileSync(__dirname + '/calls.jsonl', JSON.stringify({args, cwd: process.cwd(), env: Object.keys(process.env).filter(k => /KEY|AGENT_CLI|AZURE|OLLAMA/.test(k)).sort(),
  skills: process.env.AGENT_CLI_GLOBAL_SKILLS, deployment: process.env.AZURE_OPENAI_DEPLOYMENT_NAME, ollama: process.env.OLLAMA_BASE_URL, agentsMd: fs.readFileSync(path.join(ws, 'AGENTS.md'), 'utf8')}) + '\\n');
// A crashed resume prints nothing useful; a crashed --new-chat has already printed its chat_id (probe 1a).
if (mode === 'crash' && args.includes('--chat-id')) { console.error('Agent CLI starting in ' + ws); process.exit(1); }
let id;
if (args.includes('--chat-id')) {
  id = at('--chat-id');
  const file = path.join(chats, id, 'messages.jsonl');
  if (!fs.existsSync(file)) { console.error('Agent CLI starting in ' + ws); console.error('Missing chat session file: ' + file); process.exit(1); }
} else {
  id = 'chat-' + Date.now() + '-' + process.pid;
  fs.mkdirSync(path.join(chats, id), {recursive: true});
  fs.writeFileSync(path.join(chats, id, 'messages.jsonl'), '');
  if (mode !== 'noid') console.error('chat_id=' + id);
}
console.error('Agent CLI starting in ' + ws);
if (mode === 'crash') { console.error('[GoogleGenerativeAI Error]: 402 Payment Required'); process.exit(1); }
if (mode === 'hang') { fs.writeFileSync(__dirname + '/hang.pid', String(process.pid)); setInterval(() => {}, 1000); return; }
fs.appendFileSync(path.join(chats, id, 'messages.jsonl'), JSON.stringify({role: 'user', content: text}) + '\\n');
process.stdout.write(mode === 'empty' ? '\\n' : ${JSON.stringify(reply)} + '\\n');
`);
  chmodSync(file, 0o755);
  return file;
}

export const agentCliCalls = (bin: string) => {
  const file = path.join(path.dirname(bin), 'calls.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
};
