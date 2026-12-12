// Adapter tests with fake `claude` / `codex` / `agent-cli` executables.
// The fakes replay the shapes recorded by the Phase 1 probe (Claude Code 2.1.332, codex-cli 0.174.0).
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createClaudeAdapter} from '../src/adapters/claude.ts';
import {createCodexAdapter} from '../src/adapters/codex.ts';
import {createAgentCliAdapter} from '../src/adapters/agent-cli.ts';
import {BackendError, SessionLost} from '../src/adapters/common.ts';
import {agentCliCalls, fakeAgentCliBin} from './helpers.ts';

const folder = () => mkdtempSync(path.join(tmpdir(), 'agent-world-runner-adapter-'));
function fakeBin(dir: string, name: string, body: string) {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}
const input = (extra: object = {}) => ({id: 'pro', systemPrompt: 'You are @pro.', text: 'hello', agent: {provider: 'claude' as const}, timeoutMs: 10000, ...extra});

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

function codexFake(mode: 'ok' | 'apikey' | 'lost' | 'busy' | 'tool' | 'unavailable' | 'retry' | 'exhausted') {
  const dir = folder();
  const bin = fakeBin(dir, 'codex', `
const mode = ${JSON.stringify(mode)}, out = m => process.stdout.write(JSON.stringify(m) + '\\n');
const features = Object.fromEntries(['shell_tool','unified_exec','view_image','browser_use','computer_use','plugins','remote_plugin','apps','hooks','multi_agent','code_mode','code_mode_only','code_mode_tool_search','tool_suggest','image_generation'].map(f => [f, false]));
require('readline').createInterface({input: process.stdin}).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined) return;
  const ok = result => out({id: m.id, result});
  if (m.method === 'initialize') ok({});
  else if (m.method === 'account/read') ok({account: {type: mode === 'apikey' || process.env.OPENAI_API_KEY ? 'apiKey' : 'chatgpt'}});
  else if (m.method === 'config/read') ok({config: {features, model: mode === 'unavailable' ? 'desktop-only' : null}});
  else if (m.method === 'model/list') ok({data: [{model: 'available', isDefault: true}], nextCursor: null});
  else if (m.method === 'thread/start') ok({thread: {id: 'thread-new'}, model: m.params.model || 'gpt-test', modelProvider: 'openai'});
  else if (m.method === 'thread/resume') {
    if (mode === 'lost') out({id: m.id, error: {code: -32600, message: 'no rollout found for thread id ' + m.params.threadId}});
    else if (mode === 'busy') out({id: m.id, error: {code: -32600, message: 'thread ' + m.params.threadId + ' already has an active writer'}});
    else ok({thread: {id: m.params.threadId}, model: m.params.model || 'gpt-test', modelProvider: 'openai'});
  }
  else if (m.method === 'mcpServerStatus/list') ok({data: []});
  else if (m.method === 'turn/start') {
    ok({}); const threadId = m.params.threadId;
    if (mode === 'retry' || mode === 'exhausted') {
      const error = {message: 'Reconnecting... 1/5', codexErrorInfo: {responseStreamDisconnected: {httpStatusCode: 429}}, additionalDetails: 'sensitive'};
      const params = {threadId, turnId: 't1', willRetry: true, error};
      if (mode === 'exhausted') {
        out({method: 'error', params: {...params, willRetry: false}});
        return out({method: 'turn/completed', params: {threadId, turn: {id: 't1', status: 'failed', error}}});
      }
      out({method: 'error', params: {...params, threadId: 'other'}});
      out({method: 'error', params});
      out({method: 'error', params});
      console.error('WARN \\x1b[2mcodex_core::responses_retry\\x1b[0m: stream disconnected - retrying sampling request (1/5 in 420.999084375s)... turn_id=t1 sensitive');
      out({method: 'error', params: {...params, error: {...error, message: 'Reconnecting... 2/5'}}});
      out({method: 'error', params: {...params, error: {message: 'Reconnecting... 3/5', codexErrorInfo: {responseStreamDisconnected: {httpStatusCode: 503}}}}});
      return setTimeout(() => {
        out({method: 'item/completed', params: {threadId, item: {type: 'agentMessage', text: 'recovered'}}});
        out({method: 'turn/completed', params: {threadId, turn: {id: 't1', status: 'completed'}}});
      }, 250);
    }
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

test('codex: an unavailable inherited model falls back to the account default, while an explicit model wins', async () => {
  const adapter = codexFake('unavailable');
  assert.equal((await adapter.send(input())).model, 'available');
  assert.equal((await adapter.send(input({sessionId: 'thread-old'}))).model, 'available');
  assert.equal((await adapter.send(input({agent: {provider: 'codex', model: 'explicit'}}))).model, 'explicit');
});

test('codex: the recorded missing-thread error is SessionLost', async () => {
  await assert.rejects(codexFake('lost').send(input({sessionId: '019a0000-0000-7000-8000-000000000000'})), SessionLost);
});

test('codex: an active writer keeps the thread recoverable', async () => {
  await assert.rejects(codexFake('busy').send(input({sessionId: 'thread-old'})), /CODEX_THREAD_BUSY/);
});

test('codex: a tool item fails the turn', async () => {
  await assert.rejects(codexFake('tool').send(input()), /UNEXPECTED_TOOL/);
});

test('codex: show each 429 retry once, with only the matching delay and no raw diagnostics', async () => {
  const notices: string[] = [];
  const reply = await codexFake('retry').send(input({timeoutMs: 600000, notice: (text: string) => notices.push(text)}));
  assert.equal(reply.text, 'recovered');
  assert.equal(notices.length, 2);
  assert.match(notices[0], /rate limit \(HTTP 429\).*1\/5 at \d\d:\d\d:\d\d .+ \(in 7m 1s\)/);
  assert.match(notices[1], /2\/5 pending.*no retry time/);
  assert.doesNotMatch(notices.join(''), /sensitive/);
});

test('codex: a terminal 429 reports that automatic retries ended', async () => {
  await assert.rejects(codexFake('exhausted').send(input({notice: assert.fail})), /rate limit .*Automatic retries ended/);
});

test('codex: warn when the scheduled retry falls beyond the turn timeout', async () => {
  const notices: string[] = [];
  await codexFake('retry').send(input({notice: (text: string) => notices.push(text)}));
  assert.match(notices[0], /Retry scheduled for .*after the turn timeout at/);
});


// agent-cli: real adapter, fake binary (see fakeAgentCliBin for the probe-recorded shapes).
function agentCli(mode?: Parameters<typeof fakeAgentCliBin>[0], env: NodeJS.ProcessEnv = {}) {
  const bin = fakeAgentCliBin(mode, 'hi from agent-cli'), dir = folder();
  const adapter = createAgentCliAdapter({dir, env: {...process.env, AGENT_CLI_BIN: bin, GOOGLE_API_KEY: 'g-test', OPENAI_API_KEY: 'must-not-leak',
    ANTHROPIC_API_KEY: 'must-not-leak', AGENT_CLI_MODEL: 'planted', ...env}});
  return {adapter, bin, dir};
}
const cliInput = (extra: object = {}) => ({id: 'pro', systemPrompt: 'You are @pro.', text: 'Workflow node: debate', timeoutMs: 10000,
  agent: {provider: 'agent-cli' as const, model: 'google/vendor/model-1'}, ...extra});

test('agent-cli: a new chat saves its chat_id, a resume passes --chat-id, with read-only flags and one key', async () => {
  const {adapter, bin, dir} = agentCli();
  const first = await adapter.send(cliInput());
  assert.equal(first.text, 'hi from agent-cli');
  assert.equal(first.model, 'google/vendor/model-1');
  assert.match(first.sessionId, /^chat-/);
  await adapter.send(cliInput({sessionId: first.sessionId, systemPrompt: 'You are @pro. Edited.'}));
  const [one, two] = agentCliCalls(bin), workspace = path.join(dir, 'pro');
  assert.deepEqual(one.args, ['--workspace', workspace, '--stream-off', '--tool-permission', 'read', '--web-search', 'false',
    '--provider', 'google', '--model', 'vendor/model-1', '--new-chat', '--', 'Workflow node: debate']);
  assert.deepEqual(two.args.slice(-4), ['--chat-id', first.sessionId, '--', 'Workflow node: debate']);
  assert.equal(realpathSync(one.cwd), realpathSync(workspace));
  assert.deepEqual(one.env, ['AGENT_CLI_GLOBAL_SKILLS', 'GOOGLE_API_KEY'], 'only the selected key; no planted AGENT_CLI_* value');
  assert.equal(one.skills, 'false');
  assert.equal(one.agentsMd, 'You are @pro.');
  assert.equal(two.agentsMd, 'You are @pro. Edited.', 'AGENTS.md holds the current prompt');
});

test('agent-cli: no model uses the openai default and needs OPENAI_API_KEY', async () => {
  const {adapter, bin} = agentCli('ok', {OPENAI_API_KEY: 'o-test'});
  const reply = await adapter.send(cliInput({agent: {provider: 'agent-cli'}}));
  assert.equal(reply.model, 'openai');
  const [call] = agentCliCalls(bin);
  assert.ok(!call.args.includes('--provider') && !call.args.includes('--model'));
  assert.deepEqual(call.env, ['AGENT_CLI_GLOBAL_SKILLS', 'OPENAI_API_KEY']);
});

test('agent-cli: azure passes its key, resource and version, and the model as the deployment', async () => {
  const {adapter, bin} = agentCli('ok', {AZURE_OPENAI_API_KEY: 'a-test', AZURE_OPENAI_RESOURCE_NAME: 'res', AZURE_OPENAI_API_VERSION: 'v1',
    AZURE_OPENAI_DEPLOYMENT_NAME: 'planted'});
  await adapter.send(cliInput({agent: {provider: 'agent-cli', model: 'azure/gpt-6-luna'}}));
  const [call] = agentCliCalls(bin);
  assert.deepEqual(call.args.slice(7, 13), ['--provider', 'azure', '--model', 'gpt-6-luna', '--reasoning-effort', 'none']);
  assert.deepEqual(call.env, ['AGENT_CLI_GLOBAL_SKILLS', 'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_API_VERSION', 'AZURE_OPENAI_DEPLOYMENT_NAME', 'AZURE_OPENAI_RESOURCE_NAME']);
  assert.equal(call.deployment, 'gpt-6-luna');
  const noVersion = agentCli('ok', {AZURE_OPENAI_API_KEY: 'a-test', AZURE_OPENAI_RESOURCE_NAME: 'res', AZURE_OPENAI_API_VERSION: ''});
  await noVersion.adapter.send(cliInput({agent: {provider: 'agent-cli', model: 'azure/gpt-6-luna'}}));
  assert.ok(!agentCliCalls(noVersion.bin)[0].env.includes('AZURE_OPENAI_API_VERSION'), 'an unset version is not passed');
  const missing = agentCli('ok', {AZURE_OPENAI_API_KEY: 'a-test'});
  await assert.rejects(missing.adapter.send(cliInput({agent: {provider: 'agent-cli', model: 'azure/gpt-6-luna'}})), /AGENT_CLI_KEY_MISSING: AZURE_OPENAI_RESOURCE_NAME/);
});

test('agent-cli: ollama needs no key and gets OLLAMA_BASE_URL, local by default', async () => {
  const local = agentCli('ok', {OLLAMA_BASE_URL: ''});
  await local.adapter.send(cliInput({agent: {provider: 'agent-cli', model: 'ollama/gemma4:e4b'}}));
  const [call] = agentCliCalls(local.bin);
  assert.deepEqual(call.args.slice(7, 11), ['--provider', 'ollama', '--model', 'gemma4:e4b']);
  assert.deepEqual(call.env, ['AGENT_CLI_GLOBAL_SKILLS', 'OLLAMA_BASE_URL']);
  assert.equal(call.ollama, 'http://localhost:11434/v1');
  const remote = agentCli('ok', {OLLAMA_BASE_URL: 'http://box:11434/v1'});
  await remote.adapter.send(cliInput({agent: {provider: 'agent-cli', model: 'ollama/gemma4:e4b'}}));
  assert.equal(agentCliCalls(remote.bin)[0].ollama, 'http://box:11434/v1');
});

test('agent-cli: a missing key or an oversized turn fails before anything is spawned', async () => {
  const missing = agentCli('ok', {GOOGLE_API_KEY: ''});
  await assert.rejects(missing.adapter.send(cliInput()), (error: Error) => error instanceof BackendError && error.message === 'AGENT_CLI_KEY_MISSING: GOOGLE_API_KEY');
  assert.deepEqual(agentCliCalls(missing.bin), []);
  const large = agentCli();
  await assert.rejects(large.adapter.send(cliInput({text: 'x'.repeat(100001)})), /TURN_TOO_LARGE/);
  await assert.rejects(large.adapter.send(cliInput({text: 'a\0b'})), (error: Error) => error instanceof BackendError && error.message === 'INVALID_TURN_TEXT');
  assert.deepEqual(agentCliCalls(large.bin), []);
});

test('agent-cli: an unknown chat is SessionLost; other failures are backend errors', async () => {
  await assert.rejects(agentCli().adapter.send(cliInput({sessionId: 'gone'})), SessionLost);
  for (const sessionId of ['gone', undefined]) {
    await assert.rejects(agentCli('crash').adapter.send(cliInput({sessionId})), (error: Error) => error instanceof BackendError && error.message === 'GENERATION_FAILED');
  }
  await assert.rejects(agentCli('noid').adapter.send(cliInput()), /INVALID_PROTOCOL/);
  await assert.rejects(agentCli('empty').adapter.send(cliInput()), /EMPTY_OUTPUT/);
});

test('agent-cli: a timeout kills the process', async () => {
  const {adapter, bin} = agentCli('hang');
  await assert.rejects(adapter.send(cliInput({timeoutMs: 1500})), /TIMEOUT/);
  const pid = Number(readFileSync(path.join(path.dirname(bin), 'hang.pid'), 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.throws(() => process.kill(pid, 0));
});
