// Runner integration tests: the real router, fixture worlds and scripted fake backends.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {BackendError} from '../src/adapters/common.ts';
import {ConfigError, loadConfig} from '../src/config.ts';
import {createRouterClient} from '../src/router-client.ts';
import {LockError, openState} from '../src/state.ts';
import {createAgentCliAdapter} from '../src/adapters/agent-cli.ts';
import {agentCliCalls, fakeAgentCliBin, fakeBackend, makeWorld, repo, runWorld, sessionsOf} from './helpers.ts';

const debate = {
  pro: ['Pro case.\n\n@con\nPlease respond.'],
  con: ['Con case.\n\n@judge\nVerdict please.'],
  judge: ['Verdict text.\n<world>pass</world>'],
};
const inflight = (dir: string) => readdirSync(path.join(dir, '.agent-world-runner/inflight'));

test('debate runs to done and keeps one session per agent', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  const result = await runWorld(dir, 'Should small teams adopt monorepos?', fake.adapter);
  assert.equal(result.code, 0, result.text);
  assert.deepEqual(result.order, ['pro', 'con', 'judge']);
  assert.match(result.text, /final: Verdict text/);
  assert.deepEqual(Object.keys(sessionsOf(dir)).sort(), ['con', 'judge', 'pro']);
  assert.deepEqual(inflight(dir), []);
  assert.ok(fake.calls.every(call => !call.sessionId && call.text.includes('Conversation so far')));
});

test('a follow-up continues the same sessions and sends only unseen messages', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  await runWorld(dir, 'First question about monorepos', fake.adapter);
  const before = sessionsOf(dir);
  const result = await runWorld(dir, 'Second question about startups', fake.adapter);
  assert.equal(result.code, 0, result.text);
  const after = sessionsOf(dir);
  for (const agent of ['pro', 'con', 'judge']) assert.equal(after[agent].sessionId, before[agent].sessionId, agent);
  const pro2 = fake.calls.filter(call => call.agent === 'pro')[1];
  assert.equal(pro2.sessionId, before.pro.sessionId);
  assert.ok(pro2.text.includes('Second question about startups'));
  assert.ok(!pro2.text.includes('First question about monorepos'));
  assert.ok(!pro2.text.includes('Pro case.'));
  const judge2 = fake.calls.filter(call => call.agent === 'judge')[1];
  assert.ok(judge2.text.includes('Con case.') && !judge2.text.includes('Verdict text'));
});

test('a host action is denied, the run continues, and a follow-up runs normally', async () => {
  const dir = makeWorld('debate');
  const fake = fakeBackend({...debate, pro: ['```agent-world-host-action\n{"kind": "shell", "reason": "run tests", "payload": {"cmd": "ls"}}\n```', ...debate.pro]});
  const first = await runWorld(dir, 'Question one', fake.adapter);
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, /asked for host action "shell"; denied/);
  const pro2 = fake.calls.filter(call => call.agent === 'pro')[1];
  assert.ok(pro2.text.includes('denied'));
  // With the real router, pro's second turn in the run gets only what came after its own message.
  assert.ok(pro2.sessionId && !pro2.text.includes('Question one') && !pro2.text.includes('agent-world-host-action'), pro2.text);
  const second = await runWorld(dir, 'Question two', fake.adapter);
  assert.equal(second.code, 0, second.text);
  assert.match(second.text, /final: Verdict text/);
});

test('an off-edge handoff is blocked with exit code 2', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend({...debate, pro: ['Skipping ahead.\n\n@judge\nDecide now.']});
  const result = await runWorld(dir, 'Question', fake.adapter);
  assert.equal(result.code, 2, result.text);
  assert.match(result.text, /blocked \(workflow_edge_blocked\)/);
});

test('batch turns run in parallel and turns of one agent never overlap', async () => {
  const lead = ['Split.\n\n@a\nDo lane a.\n\n@b\nDo lane b.'];
  const parallel = fakeBackend({lead, a: ['A done.\n\n@collector\nLane a.'], b: ['B done.\n\n@collector\nLane b.']}, {delayMs: 150});
  const result = await runWorld(makeWorld('fanout'), 'Go', parallel.adapter);
  assert.equal(result.code, 0, result.text);
  assert.equal(parallel.stats().maxActive, 2);
  assert.deepEqual(result.order.slice(-1), ['collector']);

  // Two workflow nodes served by one agent: the router batches both turns, the runner serializes them.
  const shared = makeWorld('fanout', world => { world.workflow.nodes.b.agent = 'a'; });
  const serial = fakeBackend({lead, a: ['Lane done.\n\n@collector\nDone.']}, {delayMs: 150});
  const sharedResult = await runWorld(shared, 'Go', serial.adapter);
  assert.equal(sharedResult.code, 0, sharedResult.text);
  assert.equal(serial.calls.filter(call => call.agent === 'a').length, 2);
  assert.equal(serial.stats().sameAgentOverlap, false);
});

test('a backend failure exits 1 and the next run finishes the saved turn first (serial world)', async () => {
  const dir = makeWorld('debate');
  const fake = fakeBackend({...debate, con: [new BackendError('RATE_LIMITED'), ...debate.con]});
  const failed = await runWorld(dir, 'Question one', fake.adapter);
  assert.equal(failed.code, 1);
  assert.match(failed.text, /RATE_LIMITED/);
  assert.equal(inflight(dir).length, 1);
  const next = await runWorld(dir, 'Question two', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.deepEqual(next.order, ['con', 'judge', 'pro', 'con', 'judge']);
  assert.deepEqual(inflight(dir), []);
});

test('a backend failure in a parallel world is recovered on the next run', async () => {
  const dir = makeWorld('fanout');
  const lead = ['Split.\n\n@a\nDo lane a.\n\n@b\nDo lane b.'];
  const fake = fakeBackend({lead, a: ['A done.\n\n@collector\nLane a.'], b: [new BackendError('TIMEOUT'), 'B done.\n\n@collector\nLane b.']});
  const failed = await runWorld(dir, 'Go', fake.adapter);
  assert.equal(failed.code, 1);
  const next = await runWorld(dir, 'Again', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.deepEqual(next.order.slice(0, 2), ['b', 'collector']);
  assert.deepEqual(inflight(dir), []);
});

test('a saved answer is completed on recovery without a new backend call', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  let failOnce = true;
  const flaky = (router: any) => ({...router, completeTurn: (...args: any[]) => {
    if (failOnce && fake.calls.at(-1)?.agent === 'con') { failOnce = false; return Promise.reject(new Error('router failed: disk full')); }
    return router.completeTurn(...args);
  }});
  const failed = await runWorld(dir, 'Question', fake.adapter, flaky);
  assert.equal(failed.code, 1);
  const conCalls = fake.calls.filter(call => call.agent === 'con').length;
  const next = await runWorld(dir, 'Next question', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.match(next.text, /completing the saved answer of @con/);
  assert.equal(fake.calls.filter(call => call.agent === 'con').length, conCalls + 1); // only the new question's turn
});

test('a stale saved turn is dropped with a notice and the run proceeds', async () => {
  const dir = makeWorld('debate');
  const fake = fakeBackend({...debate, con: [new BackendError('TIMEOUT'), ...debate.con]});
  assert.equal((await runWorld(dir, 'Question', fake.adapter)).code, 1);
  await createRouterClient(dir).reset(); // an outside raw reset
  const next = await runWorld(dir, 'Fresh question', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.match(next.text, /dropping saved turn turn_0002 of @con/);
});

test('a router failure exits 1 and says the message was not sent', async () => {
  const dir = makeWorld('debate');
  writeFileSync(path.join(dir, '.agent-world/agent-world-state.json'), '{ not json');
  const result = await runWorld(dir, 'Question', fakeBackend(debate).adapter);
  assert.equal(result.code, 1);
  assert.match(result.text, /router failed: .*JSON.*not sent/);
});

test('every world agent must be configured; display names map to ids', async () => {
  const missing = makeWorld('debate', (_world, config) => { delete config.agents.judge; });
  assert.throws(() => loadConfig(missing), ConfigError);
  const named = makeWorld('debate', world => { world.agents.pro.name = 'Advocate'; });
  const result = await runWorld(named, 'Question', fakeBackend(debate).adapter);
  assert.equal(result.code, 0, result.text);
  assert.ok(sessionsOf(named).pro);
});

test('a lost session restarts with full context and a notice', async () => {
  const dir = makeWorld('debate'), lost = new Set<string>(), fake = fakeBackend(debate, {lost});
  await runWorld(dir, 'Question one', fake.adapter);
  lost.add(sessionsOf(dir).pro.sessionId);
  const next = await runWorld(dir, 'Question two', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.match(next.text, /@pro lost its earlier memory/);
  assert.notEqual(sessionsOf(dir).pro.sessionId, [...lost][0]);
  assert.ok(fake.calls.filter(call => call.agent === 'pro').at(-1)!.text.includes('Conversation so far'));
});

test('a changed system prompt and model keep the session and are sent on the next turn', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  await runWorld(dir, 'Question one', fake.adapter);
  const old = sessionsOf(dir).pro.sessionId;
  const prompt = path.join(dir, '.agent-world/prompts/pro.md');
  writeFileSync(prompt, readFileSync(prompt, 'utf8') + '\nBe brief.\n');
  const config = path.join(dir, 'agent-world-runner.json'), json = JSON.parse(readFileSync(config, 'utf8'));
  json.agents.pro.model = 'opus';
  writeFileSync(config, JSON.stringify(json));
  const next = await runWorld(dir, 'Question two', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.doesNotMatch(next.text, /new session/);
  assert.equal(sessionsOf(dir).pro.sessionId, old);
  const pro2 = fake.calls.filter(call => call.agent === 'pro')[1];
  assert.equal(pro2.sessionId, old);
  assert.ok(pro2.systemPrompt.includes('Be brief.'));
  assert.equal(pro2.model, 'opus');
});

test('removing an agent\'s sessions.json entry between runs starts a new session with the current prompt', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  await runWorld(dir, 'Question one', fake.adapter);
  const file = path.join(dir, '.agent-world-runner/sessions.json'), saved = JSON.parse(readFileSync(file, 'utf8'));
  const old = saved.agents.pro.sessionId;
  delete saved.agents.pro;
  writeFileSync(file, JSON.stringify(saved));
  const prompt = path.join(dir, '.agent-world/prompts/pro.md');
  writeFileSync(prompt, readFileSync(prompt, 'utf8') + '\nBe brief.\n');
  const next = await runWorld(dir, 'Question two', fake.adapter);
  assert.equal(next.code, 0, next.text);
  const pro2 = fake.calls.filter(call => call.agent === 'pro')[1];
  assert.equal(pro2.sessionId, undefined);
  assert.ok(pro2.text.includes('Conversation so far') && pro2.systemPrompt.includes('Be brief.'));
  assert.notEqual(sessionsOf(dir).pro.sessionId, old);
});

test('a changed provider starts a new session with a notice; another backend failure keeps the session', async () => {
  const dir = makeWorld('debate', (_world, config) => { config.agents.pro = {provider: 'claude'}; });
  const fake = fakeBackend({...debate, con: [...debate.con, new BackendError('RATE_LIMITED'), ...debate.con]});
  await runWorld(dir, 'Question one', fake.adapter);
  const first = sessionsOf(dir);
  assert.equal((await runWorld(dir, 'Question two', fake.adapter)).code, 1);
  assert.equal(sessionsOf(dir).con.sessionId, first.con.sessionId);
  const config = path.join(dir, 'agent-world-runner.json'), json = JSON.parse(readFileSync(config, 'utf8'));
  json.agents.pro = {provider: 'codex'};
  writeFileSync(config, JSON.stringify(json));
  const next = await runWorld(dir, 'Question three', fake.adapter);
  assert.equal(next.code, 0, next.text);
  assert.match(next.text, /@pro backend changed; starting a new session/);
  assert.notEqual(sessionsOf(dir).pro.sessionId, first.pro.sessionId);
  assert.equal(sessionsOf(dir).con.sessionId, first.con.sessionId);
});

test('sessions.json from the previous version is reused and rewritten with only provider and session id', async () => {
  const dir = makeWorld('debate', (_world, config) => { config.agents.pro = {provider: 'claude'}; });
  const fake = fakeBackend(debate);
  mkdirSync(path.join(dir, '.agent-world-runner'), {recursive: true});
  const old = {agents: {pro: {provider: 'claude', model: 'sonnet', promptHash: 'abc', sessionId: 'old-pro', seen: ['message_0001:x']},
    con: {provider: 'codex', model: '', promptHash: 'def', seen: []}, retired: {provider: 'claude', model: '', promptHash: 'g', sessionId: 'old-retired', seen: []}}};
  writeFileSync(path.join(dir, '.agent-world-runner/sessions.json'), JSON.stringify(old));
  const result = await runWorld(dir, 'Question', fake.adapter);
  assert.equal(result.code, 0, result.text);
  assert.equal(fake.calls.find(call => call.agent === 'pro')!.sessionId, 'old-pro');
  const con1 = fake.calls.find(call => call.agent === 'con')!;
  assert.equal(con1.sessionId, undefined, 'a record without a session id is dropped');
  assert.ok(con1.text.includes('Conversation so far'), 'and the agent starts as a new session');
  const saved = JSON.parse(readFileSync(path.join(dir, '.agent-world-runner/sessions.json'), 'utf8')).agents;
  for (const record of Object.values<any>(saved)) assert.deepEqual(Object.keys(record).sort(), ['provider', 'sessionId']);
  assert.equal(saved.pro.sessionId, 'old-pro');
  assert.deepEqual(saved.retired, {provider: 'claude', sessionId: 'old-retired'}, 'records of agents that did not run are shortened too');
});

test('an ollama agent is refused before anything runs, naming the agent', () => {
  const dir = makeWorld('debate', (_world, config) => { config.agents.judge = {provider: 'ollama', model: 'm'}; });
  assert.throws(() => loadConfig(dir), /agent "judge": provider "ollama" is no longer supported; use claude, codex, agent-cli \(agent-cli runs ollama\/<model>\)/);
});

test('agent-cli config: model and id forms', () => {
  const load = (judge: object, id = 'judge') => loadConfig(makeWorld('debate', (world, config) => {
    if (id !== 'judge') { world.agents[id] = world.agents.judge; delete world.agents.judge; delete config.agents.judge; }
    config.agents[id] = {provider: 'agent-cli', ...judge};
  }));
  for (const ok of [{model: 'google/gemini-x'}, {model: 'Google/gemini-x'}, {model: 'openai'}, {}, {model: 'anthropic/a/b'}, {model: 'azure/gpt-6-luna'}, {model: 'ollama/gemma4:e4b'}]) assert.doesNotThrow(() => load(ok), JSON.stringify(ok));
  assert.throws(() => load({model: 'google'}), /agent "judge": agent-cli model needs a model name, like google\/<model>/);
  assert.throws(() => load({model: 'google/'}), /needs a model name/);
  assert.throws(() => load({model: 'openai/'}), /needs a model name/);
  assert.throws(() => load({model: 'azure'}), /needs a model name, like azure\/<model>/);
  assert.throws(() => load({model: 'ollama'}), /needs a model name, like ollama\/<model>/);
  assert.throws(() => load({model: 'xai/grok'}), /agent "judge": agent-cli model must start with openai, anthropic, google, azure, ollama/);
  assert.throws(() => load({model: 'google/x'}, 'a.b'), /agent "a.b": an agent-cli agent id may use only letters, digits, - and _/);
});

test('an agent-cli agent resumes its chat across messages through the real adapter', async () => {
  const dir = makeWorld('debate', (_world, config) => { config.agents.judge = {provider: 'agent-cli', model: 'google/g-1'}; });
  const bin = fakeAgentCliBin('ok', debate.judge[0]), fake = fakeBackend(debate);
  const extra = {'agent-cli': createAgentCliAdapter({dir: path.join(dir, '.agent-world-runner/agent-cli'), env: {...process.env, AGENT_CLI_BIN: bin, GOOGLE_API_KEY: 'g-test'}})};
  const first = await runWorld(dir, 'First question', fake.adapter, undefined, undefined, extra);
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, /working: @judge \(agent-cli\/google\/g-1\)/);
  assert.match(first.text, /final: Verdict text/);
  const chatId = sessionsOf(dir).judge.sessionId;
  assert.deepEqual(sessionsOf(dir).judge, {provider: 'agent-cli', sessionId: chatId});
  const second = await runWorld(dir, 'Second question', fake.adapter, undefined, undefined, extra);
  assert.equal(second.code, 0, second.text);
  assert.equal(sessionsOf(dir).judge.sessionId, chatId);
  const calls = agentCliCalls(bin), workspace = path.join(dir, '.agent-world-runner/agent-cli/judge');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes('--chat-id') && calls[1].args.includes(chatId));
  assert.match(calls[0].agentsMd, /You are @judge/);
  const turns = readFileSync(path.join(workspace, '.agent-world/chats', chatId, 'messages.jsonl'), 'utf8').trim().split('\n');
  assert.equal(turns.length, 2, 'both turns are in the same chat');
  assert.ok(!JSON.parse(turns[1]).content.includes('First question'), 'the resumed turn sends only new messages');
  assert.equal(existsSync(path.join(dir, '.agent-world/chats')), false, 'agent-cli never uses the world folder');
});

test('a failed agent-cli new chat prints a chat_id but saves no session', async () => {
  const dir = makeWorld('debate', (_world, config) => { config.agents.judge = {provider: 'agent-cli', model: 'google/g-1'}; });
  const bin = fakeAgentCliBin('crash'), fake = fakeBackend(debate);
  const extra = {'agent-cli': createAgentCliAdapter({dir: path.join(dir, '.agent-world-runner/agent-cli'), env: {...process.env, AGENT_CLI_BIN: bin, GOOGLE_API_KEY: 'g-test'}})};
  const result = await runWorld(dir, 'First question', fake.adapter, undefined, undefined, extra);
  assert.notEqual(result.code, 0);
  assert.equal(sessionsOf(dir).judge, undefined);
  assert.equal(agentCliCalls(bin).length, 1);
});

test('the run lock refuses a second run and replaces a dead holder', () => {
  const state = openState(makeWorld('debate'));
  const release = state.acquireLock();
  assert.throws(() => state.acquireLock(), LockError);
  release();
  writeFileSync(path.join(state.workdir, '../lock'), '999999');
  state.acquireLock()();
});

test('agent-world-runner --reset clears saved turns and keeps sessions', async () => {
  const dir = makeWorld('debate');
  const fake = fakeBackend({...debate, con: [new BackendError('TIMEOUT')]});
  assert.equal((await runWorld(dir, 'Question', fake.adapter)).code, 1);
  const sessions = sessionsOf(dir);
  const out = spawnSync(process.execPath, [path.join(repo, 'src/cli.ts'), '--world', dir, '--reset'], {encoding: 'utf8'});
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(inflight(dir), []);
  assert.deepEqual(sessionsOf(dir), sessions);
  assert.equal((await createRouterClient(dir).state()).pendingTurns.length, 0);
});

test('a world from llm-router is refused with the mv that fixes it, and keeps its sessions after the move', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend({pro: [...debate.pro, ...debate.pro], con: [...debate.con, ...debate.con], judge: [...debate.judge, ...debate.judge]});
  assert.equal((await runWorld(dir, 'Question', fake.adapter)).code, 0);
  const sessions = sessionsOf(dir);
  renameSync(path.join(dir, 'agent-world-runner.json'), path.join(dir, 'llm-router.json'));
  renameSync(path.join(dir, '.agent-world-runner'), path.join(dir, '.llm-router'));

  assert.throws(() => loadConfig(dir), /mv llm-router\.json agent-world-runner\.json && mv \.llm-router \.agent-world-runner\. Claude agents start with no memory/);
  renameSync(path.join(dir, 'llm-router.json'), path.join(dir, 'agent-world-runner.json'));
  assert.throws(() => openState(dir), (error: Error) => error instanceof ConfigError && /mv \.llm-router \.agent-world-runner\. Claude agents start/.test(error.message));
  renameSync(path.join(dir, '.llm-router'), path.join(dir, '.agent-world-runner'));

  assert.equal((await runWorld(dir, 'Second question', fake.adapter)).code, 0);
  assert.deepEqual(sessionsOf(dir), sessions);
});
