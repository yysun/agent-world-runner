// HTTP endpoint tests: startServer with scripted fake backends and the real router,
// plus full-process checks of `agent-world-runner serve` and the command line with a fake `claude` binary.
import assert from 'node:assert/strict';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {networkInterfaces} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createClaudeAdapter} from '../src/adapters/claude.ts';
import type {Adapter} from '../src/adapters/common.ts';
import {ConfigError} from '../src/config.ts';
import {startServer} from '../src/server.ts';
import {fakeBackend, fakeClaudeBin, makeWorld, repo, runWorld, sessionsOf} from './helpers.ts';

const debate = {
  pro: ['Pro case.\n\n@con\nPlease respond.'],
  con: ['Con case.\n\n@judge\nVerdict please.'],
  judge: ['Verdict text.\n<world>pass</world>'],
};
const renamed = (id: string) => makeWorld('debate', world => { world.world.id = id; });
const lockFile = (dir: string) => path.join(dir, '.agent-world-runner/lock');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (check()) return;
  throw new Error(`timed out waiting for ${what}`);
}

// One adapter for every provider that forwards to whichever fake the test currently uses.
function switchable(initial: Adapter) {
  let current = initial;
  const adapter: Adapter = {send: input => current.send(input)};
  return {factory: () => ({claude: adapter, codex: adapter}), use: (next: Adapter) => { current = next; }};
}

type Reply = {status: number; headers: http.IncomingHttpHeaders; text: string};
function request(port: number, options: {method?: string; path?: string; headers?: Record<string, string>; body?: string; onResponse?: (req: http.ClientRequest, res: http.IncomingMessage) => void} = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, method: options.method || 'GET', path: options.path || '/v1/models', headers: options.headers}, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({status: res.statusCode!, headers: res.headers, text}));
      res.on('error', reject);
      options.onResponse?.(req, res);
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
const chat = (port: number, body: object, headers: Record<string, string> = {}) =>
  request(port, {method: 'POST', path: '/v1/chat/completions', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)});
const user = (content: unknown) => ({role: 'user', content});
const events = (text: string) => text.split('\n\n').filter(block => block.startsWith('data: ')).map(block => block.slice(6));
const contentOf = (reply: Reply) => JSON.parse(reply.text).choices[0].message.content as string;

test('serve lists worlds as models, listens on loopback only and refuses duplicate world ids', async () => {
  const server = await startServer({worlds: [makeWorld('debate'), renamed('other')], port: 0, adapters: switchable(fakeBackend(debate).adapter).factory});
  try {
    const models = await request(server.port);
    assert.equal(models.status, 200);
    const body = JSON.parse(models.text);
    assert.equal(body.object, 'list');
    assert.deepEqual(body.data.map((m: any) => m.id), ['debate', 'other']);
    for (const m of body.data) { assert.equal(m.object, 'model'); assert.ok(Number.isInteger(m.created)); assert.equal(m.owned_by, 'agent-world-runner'); }
    const external = Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal);
    if (external) {
      const reached = await new Promise(resolve => http.get({host: external.address, port: server.port, timeout: 2000}, () => resolve(true))
        .on('error', () => resolve(false)).on('timeout', () => resolve(false)));
      assert.equal(reached, false, `reachable on ${external.address}`);
    }
  } finally { await server.close(); }
  await assert.rejects(startServer({worlds: [makeWorld('debate'), makeWorld('debate')], port: 0}), ConfigError);
});

test('a streaming reply sends a role chunk, each agent message, a stop chunk and [DONE]', async () => {
  const dir = makeWorld('debate');
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fakeBackend(debate).adapter).factory});
  try {
    const reply = await chat(server.port, {model: 'debate', stream: true, messages: [user('Monorepos?')]});
    assert.equal(reply.status, 200);
    assert.match(String(reply.headers['content-type']), /^text\/event-stream/);
    const data = events(reply.text);
    assert.equal(data.at(-1), '[DONE]');
    const chunks = data.slice(0, -1).map(line => JSON.parse(line));
    assert.deepEqual(chunks[0].choices[0].delta, {role: 'assistant', content: ''});
    assert.deepEqual(chunks.at(-1).choices[0], {index: 0, delta: {}, finish_reason: 'stop'});
    for (const c of chunks) {
      assert.equal(c.object, 'chat.completion.chunk'); assert.equal(c.id, chunks[0].id); assert.match(c.id, /^chatcmpl-/);
      assert.equal(c.model, 'debate'); assert.ok(Number.isInteger(c.created)); assert.equal(c.choices[0].index, 0);
    }
    const text = chunks.map(c => c.choices[0].delta.content || '').join('');
    const at = ['**@pro**', '**@con**', '**@judge**'].map(label => text.indexOf(label));
    assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], text);
    assert.match(text, /Verdict text/);
    assert.doesNotMatch(text, /<world>pass<\/world>/);
    assert.equal(existsSync(lockFile(dir)), false);
  } finally { await server.close(); }
});

test('Harness receives a retry notice while the agent is still waiting', async () => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const adapter: Adapter = {async send(input) {
    input.notice?.('Codex rate limit (HTTP 429). Automatic retry 1/5 at 10:23:02 EST (in 7m 1s).');
    await waiting;
    return {sessionId: 'fake', model: 'fake', text: 'Ready.\n<world>pass</world>'};
  }};
  const server = await startServer({worlds: [makeWorld('debate')], port: 0, adapters: switchable(adapter).factory});
  try {
    let partial = '';
    const pending = request(server.port, {
      method: 'POST', path: '/v1/chat/completions',
      headers: {'content-type': 'application/json', 'user-agent': 'deepseek-harness/1.0'},
      body: JSON.stringify({model: 'debate', stream: true, messages: [user('hi')]}),
      onResponse: (_req, res) => res.on('data', chunk => { partial += chunk; }),
    });
    await until(() => partial.includes('10:23:02'), 'retry time before the backend resumes');
    assert.match(partial, /> @pro · Codex rate limit/);
    assert.doesNotMatch(partial, /Ready|\[DONE\]/);
    release();
    const reply = await pending;
    assert.equal(events(reply.text).filter(event => event.includes('Ready.')).length, 1);
    assert.equal(events(reply.text).at(-1), '[DONE]');
  } finally { release(); await server.close(); }
});

test('a non-streaming reply is a chat.completion; a follow-up sends only the last user message and keeps sessions', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory});
  try {
    const first = await chat(server.port, {model: 'debate', messages: [{role: 'system', content: 'ui system prompt'}, user('First question about monorepos')]});
    assert.equal(first.status, 200);
    const body = JSON.parse(first.text);
    assert.equal(body.object, 'chat.completion'); assert.match(body.id, /^chatcmpl-/); assert.equal(body.model, 'debate');
    assert.ok(Number.isInteger(body.created));
    assert.deepEqual(body.usage, {prompt_tokens: 0, completion_tokens: 0, total_tokens: 0});
    assert.equal(body.choices[0].finish_reason, 'stop'); assert.equal(body.choices[0].message.role, 'assistant');
    assert.match(body.choices[0].message.content, /\*\*@pro\*\*[\s\S]*Verdict text/);
    assert.doesNotMatch(body.choices[0].message.content, /<world>pass<\/world>/);
    const before = sessionsOf(dir);

    const second = await chat(server.port, {model: 'debate', messages: [
      user('First question about monorepos'), {role: 'assistant', content: body.choices[0].message.content},
      user([{type: 'text', text: 'Second question'}, {type: 'image_url', image_url: {url: 'data:,x'}}, {type: 'text', text: 'about startups'}]),
    ]});
    assert.equal(second.status, 200);
    for (const agent of ['pro', 'con', 'judge']) assert.equal(sessionsOf(dir)[agent].sessionId, before[agent].sessionId, agent);
    const pro2 = fake.calls.filter(call => call.agent === 'pro')[1];
    assert.ok(pro2.text.includes('Second question\nabout startups'), pro2.text);
    assert.ok(!pro2.text.includes('First question') && !pro2.text.includes('ui system prompt'), pro2.text);
  } finally { await server.close(); }
});

test('retrying an interrupted message resumes it once, then the same message starts a fresh run', async () => {
  const dir = makeWorld('debate');
  const fake = fakeBackend({...debate, con: [new Error('interrupted'), ...debate.con]});
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory});
  try {
    const body = {model: 'debate', messages: [user('hi')]};
    assert.match(contentOf(await chat(server.port, body)), /interrupted/);
    const retry = await chat(server.port, {...body, stream: true});
    const data = events(retry.text);
    assert.equal(data.pop(), '[DONE]');
    const chunks = data.map(line => JSON.parse(line).choices[0]);
    assert.equal(chunks.at(-1).finish_reason, 'stop');
    assert.equal(chunks.filter(c => c.delta.content?.includes('Verdict text')).length, 1);
    assert.deepEqual(fake.calls.map(call => call.agent), ['pro', 'con', 'con', 'judge']);
    assert.deepEqual(readdirSync(path.join(dir, '.agent-world-runner/inflight')), []);

    const fresh = await chat(server.port, body);
    assert.match(contentOf(fresh), /Verdict text/);
    assert.deepEqual(fake.calls.slice(4).map(call => call.agent), ['pro', 'con', 'judge']);
  } finally { await server.close(); }
});

test('an HTTP retry returns a saved verdict even if the router failed before accepting it', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  const failed = await runWorld(dir, 'hi', fake.adapter, router => ({...router,
    completeTurn: (...args: any[]) => fake.calls.at(-1)?.agent === 'judge'
      ? Promise.reject(new Error('disk full')) : router.completeTurn(...args),
  }));
  assert.equal(failed.code, 1);
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory});
  try {
    const reply = await chat(server.port, {model: 'debate', messages: [user('hi')]});
    assert.match(contentOf(reply), /Verdict text/);
    assert.equal(fake.calls.length, 3);
  } finally { await server.close(); }
});

test('Harness isolates identical greetings, recovers only the matching chat and keeps follow-ups across restarts', async () => {
  const dir = makeWorld('debate');
  const shared = fakeBackend({...debate, con: [new Error('busy')]});
  await runWorld(dir, 'hi', shared.adapter);
  const pending = path.join(dir, '.agent-world-runner/inflight/turn_0002.json');
  const saved = readFileSync(pending, 'utf8');
  const fake = fakeBackend({...debate, con: [new Error('busy'), ...debate.con]});
  const options = {worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory};
  let server = await startServer(options);
  const ask = (messages: object[], stream = false) =>
    chat(server.port, {model: 'debate', messages, stream}, {'user-agent': 'deepseek-harness/1.0 (+https://example.org)'});
  const assistant = (content: unknown) => ({role: 'assistant', content});
  try {
    const first = contentOf(await ask([user('hi')]));
    assert.match(first, /^\[\/\/\]: # \(agent-world-chat [0-9a-f-]+\)\n/);
    assert.match(first, /busy/);
    const second = await ask([user('hi')], true);
    const data = events(second.text);
    assert.equal(data.pop(), '[DONE]');
    const reply = data.map(line => JSON.parse(line).choices[0].delta.content || '').join('');
    assert.notEqual(reply.split('\n')[0], first.split('\n')[0]);
    assert.match(reply, /Verdict text/);
    assert.doesNotMatch(reply, /resuming|finishing/);
    assert.deepEqual(fake.calls.map(call => call.agent), ['pro', 'con', 'pro', 'con', 'judge']);
    assert.ok(fake.calls.every(call => !call.sessionId));

    await server.close();
    server = await startServer(options);
    const retry = contentOf(await ask([user('hi'), assistant(first), user('hi')]));
    assert.match(retry, /resuming the interrupted message/);
    assert.deepEqual(fake.calls.slice(5).map(call => call.agent), ['con', 'judge']);
    const follow = contentOf(await ask([user('hi'), assistant([{type: 'text', text: reply}]), user('Another proposal')]));
    assert.equal(follow.split('\n')[0], reply.split('\n')[0]);
    assert.deepEqual(fake.calls.slice(7).map(call => call.sessionId), ['fake-pro-2', 'fake-con-3', 'fake-judge-4']);
    assert.equal(readFileSync(pending, 'utf8'), saved);
    assert.equal(readdirSync(path.join(dir, '.agent-world-runner/chats')).length, 2);
  } finally { await server.close(); }
});

test('an explicit Harness session ID works without history and takes precedence over the Markdown marker', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate);
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory});
  const headers = {'user-agent': 'deepseek-harness/1.0', 'x-deepseek-harness-session-id': '../../another/chat'};
  try {
    const body = {model: 'debate', messages: [user('hi')]};
    const other = contentOf(await chat(server.port, body, {'user-agent': headers['user-agent']}));
    const reply = await chat(server.port, {...body, messages: [{role: 'assistant', content: other}, user('hi')]}, headers);
    assert.doesNotMatch(contentOf(reply), /agent-world-chat/);
    assert.equal(fake.calls[3].sessionId, undefined);
    await chat(server.port, body, headers);
    assert.equal(fake.calls[6].sessionId, 'fake-pro-4');
    const folders = readdirSync(path.join(dir, '.agent-world-runner/chats'));
    assert.equal(folders.length, 2);
    assert.ok(folders.every(name => /^[a-f0-9]{64}$/.test(name)));
    assert.equal(existsSync(path.join(dir, '.agent-world/agent-world-state.json')), false);
  } finally { await server.close(); }
});

test('Harness sends the greeting before its time reminder and generates a title outside the debate', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend({pro: ['What proposal?\n<world>pass</world>']});
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory});
  const headers = {'user-agent': 'deepseek-harness/1.0'};
  try {
    const reminder = '<system-reminder>\nTime sampled while preparing turn 1, step 1: 10:05\n</system-reminder>';
    const answer = await chat(server.port, {model: 'debate', messages: [user('hi'), user(reminder)]}, headers);
    assert.match(contentOf(answer), /What proposal\?/);
    assert.match(fake.calls[0].text, /\nhi\n/);
    assert.doesNotMatch(fake.calls[0].text, /system-reminder/);

    const title = 'Generate the session title from this JSON array of human messages:\n[{"seq":8,"text":"hi"}]';
    const response = await chat(server.port, {model: 'debate', stream: true, messages: [user(title)]}, headers);
    const data = events(response.text);
    assert.equal(data.pop(), '[DONE]');
    assert.equal(data.map(line => JSON.parse(line).choices[0].delta.content || '').join(''), 'hi');
    assert.equal(fake.calls.length, 1);
    assert.equal(readdirSync(path.join(dir, '.agent-world-runner/chats')).length, 1);
  } finally { await server.close(); }
});

test('requests to one world run one at a time', async () => {
  const fake = fakeBackend(debate, {delayMs: 80});
  const server = await startServer({worlds: [makeWorld('debate')], port: 0, adapters: switchable(fake.adapter).factory});
  try {
    const replies = await Promise.all([chat(server.port, {model: 'debate', messages: [user('One')]}), chat(server.port, {model: 'debate', messages: [user('Two')]})]);
    for (const reply of replies) { assert.equal(reply.status, 200); assert.match(contentOf(reply), /Verdict text/); }
    assert.equal(fake.stats().maxActive, 1);
    assert.equal(fake.calls.length, 6);
  } finally { await server.close(); }
});

test('a world locked by another process is refused with 409; a failure to open it while queued is reported in the reply', async () => {
  const dir = makeWorld('debate'), holder = spawn('sleep', ['30']);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fake = fakeBackend({...debate, judge: [async () => { await gate; return 'Verdict text.\n<world>pass</world>'; }]});
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(fake.adapter).factory});
  try {
    mkdirSync(path.dirname(lockFile(dir)), {recursive: true});
    writeFileSync(lockFile(dir), String(holder.pid));
    const locked = await chat(server.port, {model: 'debate', messages: [user('Hi')]});
    assert.equal(locked.status, 409);
    assert.equal(JSON.parse(locked.text).error.code, 'world_locked');
    assert.match(JSON.parse(locked.text).error.message, new RegExp(`pid ${holder.pid}`));
    // The pre-queue probe ignores the server's own pid, so this request is queued and then refused by the
    // real lock: the path a command-line run takes when it grabs the world while a request waits.
    for (const stream of [false, true]) {
      writeFileSync(lockFile(dir), String(process.pid));
      const raced = await chat(server.port, {model: 'debate', stream, messages: [user('Raced')]});
      assert.equal(raced.status, 200);
      const text = stream ? events(raced.text).slice(0, -1).map(line => JSON.parse(line).choices[0].delta.content || '').join('') : contentOf(raced);
      assert.match(text, /> error: another agent-world-runner run \(pid \d+\) is using this world/);
      if (stream) assert.equal(events(raced.text).at(-1), '[DONE]');
      assert.equal(readFileSync(lockFile(dir), 'utf8'), String(process.pid)); // the other run's lock is left alone
    }
    assert.equal(fake.calls.length, 0);
    writeFileSync(lockFile(dir), '999999'); // a dead holder does not block

    const first = chat(server.port, {model: 'debate', messages: [user('First')]});
    await until(() => fake.calls.some(call => call.agent === 'judge'), 'the first run to reach the judge');
    const second = chat(server.port, {model: 'debate', stream: true, messages: [user('Second')]});
    await sleep(100);
    writeFileSync(path.join(dir, 'agent-world-runner.json'), '{broken'); // the queued request now fails to open the world
    release();
    assert.equal((await first).status, 200);
    const reply = await second;
    assert.equal(reply.status, 200);
    assert.equal(events(reply.text).at(-1), '[DONE]');
    assert.match(events(reply.text).slice(0, -1).map(line => JSON.parse(line).choices[0].delta.content || '').join(''), /> error: .*agent-world-runner\.json/);
    assert.equal(existsSync(lockFile(dir)), false);
  } finally { holder.kill(); await server.close(); }
});

test('a client disconnect aborts only its run; another world\'s run in flight completes; the next request finishes the saved turn', async () => {
  const dir = makeWorld('debate'), other = renamed('other');
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const hanging = fakeBackend(debate, {hang: new Set(['con'])}), healthy = fakeBackend(debate);
  const gated = fakeBackend({...debate, con: [async () => { await gate; return debate.con[0]; }]});
  let afterwards = false; // after the disconnect, this world's backend works again
  const server = await startServer({worlds: [dir, other], port: 0, adapters: state => {
    const adapter = state.workdir.startsWith(other) ? gated.adapter : afterwards ? healthy.adapter : hanging.adapter;
    return {claude: adapter, codex: adapter};
  }});
  try {
    const elsewhere = chat(server.port, {model: 'other', messages: [user('Other world')]});
    await until(() => gated.calls.some(call => call.agent === 'con'), 'the other world to reach @con');
    const dropped = request(server.port, {method: 'POST', path: '/v1/chat/completions', headers: {'content-type': 'application/json'},
      body: JSON.stringify({model: 'debate', stream: true, messages: [user('Drop me')]}),
      onResponse: (req, res) => res.once('data', async () => {
        await until(() => hanging.calls.some(call => call.agent === 'con'), 'con to start');
        req.destroy();
      })}).catch(() => 'closed');
    assert.equal(await dropped, 'closed');
    await until(() => !existsSync(lockFile(dir)), 'the aborted run to release the world');
    assert.equal(readdirSync(path.join(dir, '.agent-world-runner/inflight')).length, 1);
    open(); // the other world's run was in flight across the disconnect
    const otherText = contentOf(await elsewhere);
    assert.match(otherText, /Verdict text/);
    assert.doesNotMatch(otherText, /error/);

    afterwards = true;
    const next = await chat(server.port, {model: 'debate', messages: [user('Carry on')]});
    assert.match(contentOf(next), /finishing 1 saved turn/);
    assert.match(contentOf(next), /Verdict text/);
    assert.deepEqual(healthy.calls.map(call => call.agent), ['con', 'judge', 'pro', 'con', 'judge']);
    assert.deepEqual(readdirSync(path.join(dir, '.agent-world-runner/inflight')), []);
  } finally { await server.close(); }
});

test('closing the server aborts runs in flight, ends their replies and releases the world', async () => {
  const dir = makeWorld('debate'), hanging = fakeBackend(debate, {hang: new Set(['con'])});
  const server = await startServer({worlds: [dir], port: 0, adapters: switchable(hanging.adapter).factory});
  const pending = chat(server.port, {model: 'debate', stream: true, messages: [user('Go')]}).catch(() => undefined);
  await until(() => hanging.calls.some(call => call.agent === 'con'), 'con to start');
  await server.close();
  await pending;
  assert.equal(existsSync(lockFile(dir)), false);
  assert.equal(readdirSync(path.join(dir, '.agent-world-runner/inflight')).length, 1);
});

test('a request cancelled while queued never reaches the router', async () => {
  const dir = makeWorld('debate'), hanging = fakeBackend(debate, {hang: new Set(['pro'])}), backend = switchable(hanging.adapter);
  const server = await startServer({worlds: [dir], port: 0, adapters: backend.factory});
  try {
    const drop = (message: string, after: () => Promise<void>) => request(server.port, {method: 'POST', path: '/v1/chat/completions',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({model: 'debate', stream: true, messages: [user(message)]}),
      onResponse: (req, res) => res.once('data', async () => { await after(); req.destroy(); })}).catch(() => 'closed');
    let queuedDropped = false;
    const running = drop('first-message', () => until(() => queuedDropped, 'the queued request to be dropped', 10000));
    await until(() => hanging.calls.length > 0, 'the first run to start');
    await drop('QUEUED-TOKEN-7731', async () => undefined);
    queuedDropped = true;
    await running;
    await until(() => !existsSync(lockFile(dir)), 'the world to be released');
    backend.use(fakeBackend(debate).adapter);
    assert.match(contentOf(await chat(server.port, {model: 'debate', messages: [user('After')]})), /Verdict text/);
    const files = spawnSync('grep', ['-rl', 'QUEUED-TOKEN-7731', dir], {encoding: 'utf8'}).stdout.trim();
    assert.equal(files, '', `the cancelled message was written to: ${files}`);
  } finally { await server.close(); }
});

test('blocked runs and backend errors are reported in the reply text with status 200', async () => {
  const blocked = fakeBackend({...debate, pro: ['Skipping ahead.\n\n@judge\nDecide now.']});
  const failing = fakeBackend({...debate, con: [new Error('backend exploded')]});
  const backend = switchable(blocked.adapter);
  const server = await startServer({worlds: [makeWorld('debate'), renamed('other')], port: 0, adapters: backend.factory});
  try {
    const plain = await chat(server.port, {model: 'debate', messages: [user('Go')]});
    assert.equal(plain.status, 200);
    assert.match(contentOf(plain), /blocked \(workflow_edge_blocked\)/);
    backend.use(failing.adapter);
    const streamed = await chat(server.port, {model: 'other', stream: true, messages: [user('Go')]});
    assert.equal(streamed.status, 200);
    const text = events(streamed.text).slice(0, -1).map(line => JSON.parse(line).choices[0].delta.content || '').join('');
    assert.match(text, /> error: .*backend exploded/);
    assert.equal(events(streamed.text).at(-1), '[DONE]');
  } finally { await server.close(); }
});

test('requests are checked for host, route, content type, model and body; any Authorization is ignored', async () => {
  const fake = fakeBackend(debate);
  const server = await startServer({worlds: [makeWorld('debate')], port: 0, adapters: switchable(fake.adapter).factory});
  const auth = {authorization: 'Bearer anything'};
  const errorOf = (reply: Reply, status: number, code: string) => {
    assert.equal(reply.status, status, reply.text);
    const body = JSON.parse(reply.text);
    assert.equal(body.error.code, code); assert.equal(typeof body.error.message, 'string'); assert.equal(typeof body.error.type, 'string');
  };
  try {
    errorOf(await request(server.port, {headers: {...auth, host: `evil.example:${server.port}`}}), 403, 'forbidden');
    errorOf(await request(server.port, {headers: {...auth, host: `127.0.0.1:${server.port + 1}`}}), 403, 'forbidden');
    assert.equal((await request(server.port, {headers: {...auth, host: `localhost:${server.port}`}})).status, 200);
    assert.equal((await request(server.port, {headers: {...auth, host: `host.docker.internal:${server.port}`}})).status, 200);
    assert.equal((await request(server.port)).status, 200); // no API key: no Authorization needed
    errorOf(await request(server.port, {headers: auth, path: '/v1/embeddings'}), 404, 'not_found');
    const ok = {model: 'debate', messages: [user('Hi')]};
    errorOf(await request(server.port, {method: 'POST', path: '/v1/chat/completions', headers: {...auth, 'content-type': 'text/plain'}, body: JSON.stringify(ok)}), 415, 'invalid_request_error');
    errorOf(await request(server.port, {method: 'POST', path: '/v1/chat/completions', headers: {...auth, 'content-type': 'application/json'}, body: '{nope'}), 400, 'invalid_request_error');
    errorOf(await chat(server.port, {...ok, model: 'missing'}, auth), 404, 'model_not_found');
    errorOf(await chat(server.port, {model: 'debate', messages: [user('Hi'), {role: 'assistant', content: 'Hello'}]}, auth), 400, 'invalid_request_error');
    errorOf(await chat(server.port, {model: 'debate', messages: [user([{type: 'image_url', image_url: {url: 'data:,x'}}])]}, auth), 400, 'invalid_request_error');
    assert.equal(fake.calls.length, 0);
    const accepted = await chat(server.port, ok, {...auth, 'content-type': 'application/json; charset=utf-8'});
    assert.equal(accepted.status, 200);
    assert.match(contentOf(accepted), /Verdict text/);
  } finally { await server.close(); }
});

test('a pre-aborted run posts no message', async () => {
  const dir = makeWorld('debate'), fake = fakeBackend(debate), controller = new AbortController();
  controller.abort();
  const result = await runWorld(dir, 'ABORTED-TOKEN-5521', fake.adapter, undefined, controller.signal);
  assert.equal(result.code, 1);
  assert.equal(fake.calls.length, 0);
  assert.equal(spawnSync('grep', ['-rl', 'ABORTED-TOKEN-5521', dir], {encoding: 'utf8'}).stdout.trim(), '');
});

test('aborting a claude turn kills its CLI process', async () => {
  const bin = fakeClaudeBin({}, ['pro']), dir = makeWorld('debate');
  const adapter = createClaudeAdapter({workdir: dir, env: {...process.env, CLAUDE_BIN: bin}});
  const controller = new AbortController(), pidFile = path.join(path.dirname(bin), 'hang.pid');
  const sent = adapter.send({systemPrompt: 'You are @pro.', text: 'hello', agent: 'pro', timeoutMs: 30000, signal: controller.signal});
  await until(() => existsSync(pidFile) && statSync(pidFile).size > 0, 'the fake CLI to start');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  controller.abort();
  await assert.rejects(sent, /CANCELLED/);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'the CLI process to exit');
});

// Full processes: the real command line and server, with every agent on a fake `claude` binary.
const claudeWorld = () => makeWorld('debate', (_world, config) => { for (const id of Object.keys(config.agents)) config.agents[id] = {provider: 'claude'}; });
const fakeReplies = {pro: debate.pro[0], con: debate.con[0], judge: debate.judge[0]};
const cli = path.join(repo, 'src/cli.ts');

test('the command line runs a world through the claude CLI', () => {
  const result = spawnSync(process.execPath, [cli, '--world', claudeWorld(), 'Monorepos?'], {encoding: 'utf8', env: {...process.env, CLAUDE_BIN: fakeClaudeBin(fakeReplies)}});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /@pro \(.*\):\nPro case\.[\s\S]*@judge[\s\S]*== done ==\nVerdict text/);
});

test('a bad serve option prints usage; serve takes several worlds', async () => {
  const bad = spawnSync(process.execPath, [cli, 'serve', '--world', claudeWorld(), '--port', ''], {encoding: 'utf8'});
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /usage:/);
  const child = spawn(process.execPath, [cli, '--world', claudeWorld(), 'serve', '--world', makeWorld('debate', world => { world.world.id = 'second'; }), '--port', '0'],
    {stdio: ['ignore', 'ignore', 'pipe']});
  try {
    let stderr = '';
    child.stderr!.on('data', chunk => { stderr += chunk; });
    await until(() => /serving/.test(stderr), 'the server to start', 10000);
    assert.match(stderr, /serving debate, second at/);
  } finally { child.kill('SIGKILL'); }
});

test('agent-world-runner serve answers over HTTP and shuts down on SIGTERM', async () => {
  const dir = claudeWorld();
  const child: ChildProcess = spawn(process.execPath, [cli, 'serve', '--world', dir, '--port', '0'],
    {env: {...process.env, CLAUDE_BIN: fakeClaudeBin(fakeReplies)}, stdio: ['ignore', 'ignore', 'pipe']});
  try {
    let stderr = '';
    child.stderr!.on('data', chunk => { stderr += chunk; });
    await until(() => /serving .* at http/.test(stderr), 'the server to start', 10000);
    assert.doesNotMatch(stderr, /API_KEY/);
    const port = Number(/127\.0\.0\.1:(\d+)\/v1/.exec(stderr)![1]);
    const reply = await chat(port, {model: 'debate', stream: true, messages: [user('Monorepos?')]});
    assert.match(events(reply.text).slice(0, -1).map(line => JSON.parse(line).choices[0].delta.content || '').join(''), /\*\*@pro\*\*[\s\S]*Verdict text/);
    const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
    child.kill('SIGTERM');
    assert.equal(await exited, 0);
  } finally { child.kill('SIGKILL'); }
});

test('serve and the command line refuse at startup a world whose state folder still has the llm-router name', async () => {
  const dir = claudeWorld();
  mkdirSync(path.join(dir, '.llm-router'));
  await assert.rejects(startServer({worlds: [dir], port: 0}), /mv \.llm-router \.agent-world-runner/);
  const result = spawnSync(process.execPath, [cli, '--world', dir, 'Question'], {encoding: 'utf8', env: {...process.env, CLAUDE_BIN: fakeClaudeBin(fakeReplies)}});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /mv \.llm-router \.agent-world-runner\. Claude agents start with no memory/);
  assert.equal(existsSync(path.join(dir, '.agent-world-runner')), false);
});
