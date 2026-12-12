// Subscription process tests with disposable profiles. No personal credentials or live model calls.
import assert from 'node:assert/strict';
import {spawnSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {createCodexAdapter} from '../src/adapters/codex.ts';
import {createClaudeAdapter} from '../src/adapters/claude.ts';
import {profileEnvironment} from '../src/adapters/profiles.ts';
import {repo, sessionsOf} from './helpers.ts';

function fixture(t: TestContext) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'runner test '));
  t.after(() => rmSync(HOME, {recursive: true, force: true}));
  const personal = path.join(HOME, 'personal'), root = path.join(HOME, '.agent-world-profiles');
  mkdirSync(personal);
  writeFileSync(path.join(personal, 'login'), '');
  const bin = path.join(repo, 'test/fixtures/subscription.cjs');
  const env = {PATH: process.env.PATH, HOME, CODEX_BIN: bin, CLAUDE_BIN: bin, OPENAI_API_KEY: 'canary', ANTHROPIC_API_KEY: 'canary',
    CLAUDE_CONFIG_DIR: personal, CODEX_HOME: personal, CODEX_SQLITE_HOME: personal};
  const events = (): any[] => readFileSync(path.join(HOME, 'events'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const login = (provider: string) => {
    const dir = path.join(root, provider);
    mkdirSync(dir, {recursive: true, mode: 0o700});
    writeFileSync(path.join(dir, 'login'), '');
  };
  return {env, root, personal, events, login};
}

for (const provider of ['codex', 'claude'] as const) {
  test(`${provider} uses the same isolated profile for auth, creation and resume`, async t => {
    const {env, root, personal, events, login} = fixture(t);
    const make = provider === 'codex' ? createCodexAdapter : createClaudeAdapter;
    const send = (sessionId?: string) => make({workdir: env.HOME, env: profileEnvironment(provider, env)}).send({
      id: 'agent', agent: {provider}, sessionId, systemPrompt: 'Test', text: 'Hello', timeoutMs: 5000,
    });
    await assert.rejects(send(), provider === 'codex' ? /CHATGPT_LOGIN_REQUIRED/ : /CLAUDE_LOGIN_REQUIRED/);
    assert.deepEqual(events().map(e => e.action), ['auth']);
    login(provider);
    const {sessionId} = await send();
    assert.equal((await send(sessionId)).sessionId, sessionId);
    assert.deepEqual(events().map(e => e.action), ['auth', 'auth', 'start', 'auth', 'resume']);
    const home = path.join(root, provider);
    for (const e of events()) {
      assert.equal(e.home, home);
      assert.equal(e.sqlite, undefined);
      assert.equal(e.key, false);
      assert.equal(e.other, undefined);
    }
    assert.equal(readFileSync(path.join(home, sessionId), 'utf8'), 'turn\nturn\n');
    assert.deepEqual(readdirSync(personal), ['login']);
  });
}

const cli = path.join(repo, 'src/cli.ts');
function world(t: TestContext) {
  const setup = fixture(t), {env} = setup;
  const run = (arg: string, input = '', status = 0) => {
    const result = spawnSync(process.execPath, [cli, ...(arg === 'init' ? ['init', 'direct-handoff'] : [arg])],
      {cwd: env.HOME, env, input, encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, status, result.stderr);
    return result.stdout + result.stderr;
  };
  assert.match(run('init'), /CODEX_HOME=.*codex login/);
  writeFileSync(path.join(env.HOME, 'agent-world-runner.json'), JSON.stringify({agents: {sender: {provider: 'codex'}, receiver: {provider: 'claude'}}}));
  return {...setup, run, sessions: () => sessionsOf(env.HOME)};
}

test('CLI, reset, chat and HTTP use persistent runner profiles and separate chat IDs', async t => {
  const {env, login, run, sessions, events, personal, root} = world(t);
  login('codex'); login('claude');
  assert.match(run('First task'), /== done ==/);
  const before = sessions();
  for (const {provider, profile, sessionId} of Object.values<any>(before)) {
    assert.equal(profile, 'runner');
    assert.equal(readFileSync(path.join(root, provider, sessionId), 'utf8'), 'turn\n');
  }
  run('--reset');
  assert.match(run('Follow up'), /== done ==/);
  assert.match(run('chat', 'Third task\n/exit\n'), /== done ==/);
  assert.deepEqual(sessions(), before);
  const child = spawn(process.execPath, [cli, 'serve', '--world', '.', '--port', '0'], {cwd: env.HOME, env});
  try {
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    t.after(() => clearTimeout(timer));
    for await (const chunk of child.stderr) {
      stderr += chunk;
      const base = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/v1/)?.[0];
      if (!base) continue;
      const models = await (await fetch(base + '/models')).json() as any;
      for (const id of ['one', 'two', 'one']) {
        const response = await fetch(base + '/chat/completions', {method: 'POST',
          headers: {'content-type': 'application/json', 'x-deepseek-harness-session-id': id},
          body: JSON.stringify({model: models.data[0].id, messages: [{role: 'user', content: 'Task'}]})});
        assert.match(await response.text(), /Verdict/);
      }
      break;
    }
    assert.match(stderr, /serving/);
  } finally {
    if (child.kill()) await once(child, 'exit');
  }
  for (const provider of ['codex', 'claude']) {
    const calls = events().filter(e => e.home === path.join(root, provider) && e.id);
    assert.deepEqual(calls.map(e => e.action), ['start', 'resume', 'resume', 'start', 'start', 'resume']);
    assert.equal(new Set(calls.map(e => e.id)).size, 3);
    assert.equal(calls[3].id, calls[5].id);
  }
  assert.deepEqual(readdirSync(personal), ['login']);
  assert.ok(events().every(e => !e.key && !e.other && !e.sqlite && e.home.startsWith(root + path.sep)));
});

test('login failures tell users how to retry without personal history or a second generation', t => {
  const {login, run, events, personal, root} = world(t);
  assert.match(run('First task', '', 1), /CHATGPT_LOGIN_REQUIRED.*CODEX_HOME=.*codex login/);
  assert.deepEqual(events().map(e => e.action), ['auth']);
  login('codex');
  assert.match(run('Follow up', '', 1), /CLAUDE_LOGIN_REQUIRED.*CLAUDE_CONFIG_DIR=.*claude auth login/);
  assert.deepEqual(events().filter(e => e.id).map(e => e.home), [path.join(root, 'codex')]);
  login('claude');
  assert.match(run('Follow up'), /== done ==/);
  assert.deepEqual(readdirSync(personal), ['login']);
  const dir = path.join(root, 'codex');
  rmSync(dir, {recursive: true});
  writeFileSync(dir, 'blocked');
  const count = events().length;
  assert.match(run('Another task', '', 1), /PROFILE_UNAVAILABLE/);
  assert.equal(events().length, count);
});

test('mixed legacy and isolated IDs stay in their own homes, including recovery after loss', t => {
  const {env, login, root, personal, run, sessions} = world(t);
  const state = path.join(env.HOME, '.agent-world-runner');
  mkdirSync(state);
  const original = {provider: 'claude', sessionId: 'original'};
  writeFileSync(path.join(state, 'sessions.json'), JSON.stringify({agents: {receiver: original}}));
  const legacy = path.join(personal, original.sessionId);
  writeFileSync(legacy, '');
  login('codex');
  run('First task');
  const before = sessions();
  run('Second task');
  assert.deepEqual(sessions(), before);
  assert.deepEqual(before.receiver, original);
  assert.equal(readFileSync(legacy, 'utf8'), 'turn\nturn\n');
  const id = before.sender.sessionId;
  rmSync(path.join(root, 'codex', id));
  writeFileSync(path.join(personal, id), 'untouched');
  assert.match(run('Third task'), /lost its earlier memory/);
  assert.notEqual(sessions().sender.sessionId, id);
  assert.equal(sessions().sender.profile, 'runner');
  assert.equal(readFileSync(path.join(personal, id), 'utf8'), 'untouched');
  rmSync(legacy);
  assert.match(run('Fourth task', '', 1), /CLAUDE_LOGIN_REQUIRED/);
  assert.deepEqual(sessions().receiver, original);
  login('claude');
  run('Fifth task');
  assert.equal(sessions().receiver.profile, 'runner');
  assert.notEqual(sessions().receiver.sessionId, original.sessionId);
});
