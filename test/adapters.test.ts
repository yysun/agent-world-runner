// Adapter tests with fake `claude` / `codex` executables and a fake Ollama HTTP server.
// The fakes replay the shapes recorded by the Phase 1 probe (Claude Code 2.1.332, codex-cli 0.174.0).
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createClaudeAdapter} from '../src/adapters/claude.ts';
import {createCodexAdapter} from '../src/adapters/codex.ts';
import {BackendError, SessionLost} from '../src/adapters/common.ts';
import {createOllamaAdapter} from '../src/adapters/ollama.ts';

const folder = () => mkdtempSync(path.join(tmpdir(), 'llm-router-adapter-'));
function fakeBin(dir: string, name: string, body: string) {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}
const input = (extra: object = {}) => ({systemPrompt: 'You are @pro.', text: 'hello', agent: {provider: 'claude' as const}, timeoutMs: 10000, ...extra});

function claudeFake(mode: 'ok' | 'api' | 'tools' | 'lost' | 'crash') {
  const dir = folder(), marker = path.join(dir, 'generated');
  const bin = fakeBin(dir, 'claude', `
const args = process.argv.slice(2), out = m => console.log(JSON.stringify(m)), mode = ${JSON.stringify(mode)};
if (args.includes('auth')) { console.log(JSON.stringify({loggedIn: true, authMethod: mode === 'api' ? 'console' : 'claude.ai', apiProvider: 'firstParty'}, null, 2)); process.exit(0); } // indented, like Claude Code 2.1.332
require('fs').writeFileSync(${JSON.stringify(marker)}, args.join(' ') + ' KEY=' + (process.env.ANTHROPIC_API_KEY ? 'leaked' : 'none'));
const sid = args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1];
if (mode === 'lost') { out({type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID: ' + sid]}); process.exit(1); }
if (mode === 'crash') process.exit(1);
out({type: 'system', subtype: 'init', tools: mode === 'tools' ? ['Bash'] : [], mcp_servers: [], session_id: sid});
out({type: 'assistant', message: {model: 'claude-test', content: [{type: 'text', text: 'hi from claude'}]}});
out({type: 'result', subtype: 'success', is_error: false, result: 'hi from claude', session_id: sid});`);
  return {adapter: createClaudeAdapter({workdir: dir, env: {...process.env, CLAUDE_BIN: bin, ANTHROPIC_API_KEY: 'must-not-leak'}}), marker};
}

test('claude: a subscription login runs a new session, then resumes it', async () => {
  const {adapter, marker} = claudeFake('ok');
  const first = await adapter.send(input());
  assert.equal(first.text, 'hi from claude');
  assert.equal(first.model, 'claude-test');
  await adapter.send(input({sessionId: first.sessionId}));
  const recorded = (await import('node:fs')).readFileSync(marker, 'utf8');
  assert.match(recorded, new RegExp(`--resume ${first.sessionId}`));
  assert.match(recorded, /KEY=none/);
});

test('claude: a non-subscription login is refused before any generation call', async () => {
  const {adapter, marker} = claudeFake('api');
  await assert.rejects(adapter.send(input()), (error: Error) => error instanceof BackendError && error.message === 'CLAUDE_SUBSCRIPTION_REQUIRED');
  assert.equal(existsSync(marker), false);
});

test('claude: an init listing tools fails the turn', async () => {
  await assert.rejects(claudeFake('tools').adapter.send(input()), /UNSAFE_CONFIGURATION/);
});

test('claude: the recorded missing-session error is SessionLost; other failures are not', async () => {
  await assert.rejects(claudeFake('lost').adapter.send(input({sessionId: '35e86f62-7ab6-4595-bdb0-90b6b8119b27'})), SessionLost);
  await assert.rejects(claudeFake('crash').adapter.send(input({sessionId: '35e86f62-7ab6-4595-bdb0-90b6b8119b27'})), (error: Error) => error instanceof BackendError);
});

function codexFake(mode: 'ok' | 'apikey' | 'lost' | 'tool') {
  const dir = folder();
  const bin = fakeBin(dir, 'codex', `
const mode = ${JSON.stringify(mode)}, out = m => process.stdout.write(JSON.stringify(m) + '\\n');
const features = Object.fromEntries(['shell_tool','unified_exec','view_image','browser_use','computer_use','plugins','remote_plugin','apps','hooks','multi_agent','code_mode','code_mode_only','code_mode_tool_search','tool_suggest','image_generation'].map(f => [f, false]));
require('readline').createInterface({input: process.stdin}).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined) return;
  const ok = result => out({id: m.id, result});
  if (m.method === 'initialize') ok({});
  else if (m.method === 'account/read') ok({account: {type: mode === 'apikey' || process.env.OPENAI_API_KEY ? 'apiKey' : 'chatgpt'}});
  else if (m.method === 'config/read') ok({config: {features}});
  else if (m.method === 'thread/start') ok({thread: {id: 'thread-new'}, model: 'gpt-test', modelProvider: 'openai'});
  else if (m.method === 'thread/resume') mode === 'lost' ? out({id: m.id, error: {code: -32600, message: 'no rollout found for thread id ' + m.params.threadId}}) : ok({thread: {id: m.params.threadId}, model: 'gpt-test', modelProvider: 'openai'});
  else if (m.method === 'mcpServerStatus/list') ok({data: []});
  else if (m.method === 'turn/start') {
    ok({}); const threadId = m.params.threadId;
    if (mode === 'tool') out({method: 'item/started', params: {threadId, item: {type: 'commandExecution'}}});
    out({method: 'item/completed', params: {threadId, item: {type: 'agentMessage', text: 'hi from codex'}}});
    out({method: 'turn/completed', params: {threadId, turn: {id: 't1', status: 'completed'}}});
  }
});`);
  return createCodexAdapter({workdir: dir, env: {...process.env, CODEX_BIN: bin, OPENAI_API_KEY: 'must-not-leak'}});
}

test('codex: a ChatGPT login starts and resumes threads', async () => {
  const adapter = codexFake('ok');
  const first = await adapter.send(input());
  assert.deepEqual(first, {sessionId: 'thread-new', text: 'hi from codex', model: 'gpt-test'});
  assert.equal((await adapter.send(input({sessionId: 'thread-old'}))).sessionId, 'thread-old');
});

test('codex: a non-ChatGPT account is refused', async () => {
  await assert.rejects(codexFake('apikey').send(input()), /CHATGPT_LOGIN_REQUIRED/);
});

test('codex: the recorded missing-thread error is SessionLost', async () => {
  await assert.rejects(codexFake('lost').send(input({sessionId: '019a0000-0000-7000-8000-000000000000'})), SessionLost);
});

test('codex: a tool item fails the turn', async () => {
  await assert.rejects(codexFake('tool').send(input()), /UNEXPECTED_TOOL/);
});

test('ollama: history continues across calls; a missing history file is SessionLost', async () => {
  const bodies: any[] = [];
  const server = createServer((request, response) => {
    let raw = ''; request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      bodies.push(JSON.parse(raw));
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({model: 'm', choices: [{message: {content: `reply ${bodies.length}`}}]}));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`, dir = folder();
    const adapter = createOllamaAdapter({historyDir: dir});
    const agent = {provider: 'ollama' as const, model: 'm', baseUrl};
    const first = await adapter.send(input({agent}));
    await adapter.send(input({agent, sessionId: first.sessionId, text: 'again'}));
    assert.deepEqual(bodies[1].messages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(bodies[1].messages[2].content, 'reply 1');
    rmSync(path.join(dir, `${first.sessionId}.json`));
    await assert.rejects(adapter.send(input({agent, sessionId: first.sessionId})), SessionLost);
  } finally { server.close(); }
});
