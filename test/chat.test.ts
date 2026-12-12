// `agent-world chat` and command-word tests: the real command line in a child process, with every agent
// on a fake `claude` binary and the real router. Piped stdin covers the line loop; a pseudo-terminal
// (test/fixtures/pty.py) covers Ctrl-C in raw terminal mode.
import assert from 'node:assert/strict';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fakeClaudeBin, makeWorld, repo, sessionsOf} from './helpers.ts';

const cli = path.join(repo, 'src/cli.ts');
const S = '<world>pass</world>';
const replies = {pro: 'Pro case.\n\n@con\nRespond.', con: 'Con case.\n\n@judge\nDecide.', judge: `Verdict text.\n${S}`};
const claudeWorld = () => makeWorld('debate', (_world, config) => { for (const id of Object.keys(config.agents)) config.agents[id] = {provider: 'claude'}; });
const lockFile = (dir: string) => path.join(dir, '.agent-world-runner/lock');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (check()) return;
  throw new Error(`timed out waiting for ${what}`);
}
const calls = (bin: string) => existsSync(path.join(path.dirname(bin), 'calls.jsonl'))
  ? readFileSync(path.join(path.dirname(bin), 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function start(args: string[], bin: string, command = process.execPath) {
  const child: ChildProcess = spawn(command, args, {env: {...process.env, HOME: path.dirname(bin), CLAUDE_BIN: bin}, stdio: ['pipe', 'pipe', 'pipe']});
  const io = {out: '', err: '', code: undefined as number | null | undefined};
  child.stdout!.on('data', chunk => { io.out += chunk; });
  child.stderr!.on('data', chunk => { io.err += chunk; });
  const exited = new Promise<number | null>(resolve => child.once('exit', code => { io.code = code; resolve(code); }));
  const count = (pattern: RegExp) => (io.out + io.err).match(new RegExp(pattern.source, 'g'))?.length ?? 0;
  return {child, io, exited, count, send: (line: string) => child.stdin!.write(line + '\n'),
    waitFor: (pattern: RegExp, times = 1) => until(() => count(pattern) >= times, `${pattern} x${times}\n${io.out}${io.err}`)};
}
const chat = (dir: string, bin: string) => start([cli, 'chat', '--world', dir], bin);

test('chat runs piped messages in order; a follow-up continues the sessions with only unseen messages', async () => {
  const dir = claudeWorld(), bin = fakeClaudeBin(replies), c = chat(dir, bin);
  c.send('First question about monorepos');
  await c.waitFor(/== done ==/);
  assert.equal(existsSync(lockFile(dir)), false, 'the lock is released between messages');
  const before = sessionsOf(dir);
  c.send('Second question about startups');
  c.child.stdin!.end();
  assert.equal(await c.exited, 0, c.io.err);
  assert.equal(c.count(/== done ==/), 2);
  assert.equal(c.count(/@pro \(claude\) is working/), 2);
  for (const agent of ['pro', 'con', 'judge']) assert.equal(sessionsOf(dir)[agent].sessionId, before[agent].sessionId, agent);
  const pro = calls(bin).filter(call => call.agent === 'pro');
  assert.equal(pro[1].resumed, true);
  assert.ok(pro[1].input.includes('Second question about startups') && !pro[1].input.includes('First question'), pro[1].input);
});

test('chat commands: /help, unknown commands are not sent, /reset keeps sessions, /exit', async () => {
  const dir = claudeWorld(), bin = fakeClaudeBin(replies), c = chat(dir, bin);
  c.send('Hello');
  await c.waitFor(/== done ==/);
  const sessions = sessionsOf(dir), sent = calls(bin).length;
  c.send('/help'); c.send('/nonsense'); c.send('/reset'); c.send('/exit'); c.send('Never sent');
  assert.equal(await c.exited, 0, c.io.err);
  assert.match(c.io.err, /commands: \/reset/);
  assert.match(c.io.err, /unknown command; \/help lists commands/);
  assert.match(c.io.err, /router run state and saved turns cleared; agent sessions kept/);
  assert.deepEqual(sessionsOf(dir), sessions);
  assert.equal(calls(bin).length, sent);
});

test('a blocked run and a locked world print a reason and the chat continues', async () => {
  const dir = claudeWorld(), holder = spawn('sleep', ['30']);
  const c = chat(dir, fakeClaudeBin({...replies, pro: 'Skipping ahead.\n\n@judge\nDecide now.'}));
  try {
    c.send('Go');
    await c.waitFor(/blocked \(workflow_edge_blocked\)/);
    writeFileSync(lockFile(dir), String(holder.pid));
    c.send('Again');
    await c.waitFor(/error: another agent-world-runner run \(pid \d+\) is using this world/);
    assert.equal(readFileSync(lockFile(dir), 'utf8'), String(holder.pid));
    rmSync(lockFile(dir));
    c.send('/help');
    c.child.stdin!.end();
    assert.equal(await c.exited, 0, c.io.err);
    assert.match(c.io.err, /commands:/);
  } finally { holder.kill(); }
});

test('chat refuses a bad world at startup and extra arguments', () => {
  const bin = fakeClaudeBin(replies);
  const missing = spawnSync(process.execPath, [cli, 'chat', '--world', path.join(repo, 'no-such-world')], {encoding: 'utf8', env: {...process.env, HOME: path.dirname(bin), CLAUDE_BIN: bin}, input: 'Hi\n'});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /error: /);
  for (const args of [['chat', 'extra', 'words'], ['chat', '--port', '1']]) {
    const result = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8'});
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /usage:/);
  }
});

test('Ctrl-C (SIGINT) stops the running message and keeps the chat; the next message finishes the saved turn', async () => {
  const dir = claudeWorld(), bin = fakeClaudeBin(replies, ['con']), c = chat(dir, bin);
  const pidFile = path.join(path.dirname(bin), 'hang.pid');
  c.send('First');
  await until(() => existsSync(pidFile), 'con to hang');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  c.child.kill('SIGINT');
  await c.waitFor(/interrupted; unfinished turns resume on the next message/);
  await until(() => !pidAlive(pid), 'the hanging CLI to be killed');
  await until(() => !existsSync(lockFile(dir)), 'the world to be released');
  c.send('Second');
  await c.waitFor(/== done ==/, 2);
  assert.match(c.io.err, /finishing 1 saved turn/);
  c.child.kill('SIGINT'); // at the prompt: ends the chat
  assert.equal(await c.exited, 0, c.io.err);
});

test('in a terminal, Ctrl-C stops the run and Ctrl-C at an empty prompt ends the chat', async () => {
  const dir = claudeWorld(), bin = fakeClaudeBin(replies, ['con']);
  const c = start(['-I', path.join(repo, 'test/fixtures/pty.py'), process.execPath, cli, 'chat', '--world', dir], bin, 'python3');
  const pidFile = path.join(path.dirname(bin), 'hang.pid');
  await c.waitFor(/you> /);
  c.child.stdin!.write('First question\r');
  await until(() => existsSync(pidFile), 'con to hang');
  c.child.stdin!.write('\x03');
  await c.waitFor(/interrupted; unfinished turns resume/);
  await c.waitFor(/you> /, 2);
  c.child.stdin!.write('half a line\x03');
  await c.waitFor(/you> /, 3);
  assert.equal(c.io.code, undefined, 'a partly typed line is cleared, not the end of the chat');
  c.child.stdin!.write('\x03');
  assert.equal(await c.exited, 0, c.io.out);
  assert.equal(existsSync(lockFile(dir)), false);
});

test('command words: mistyped commands are refused, messages and --world-first commands still work', async () => {
  const bin = fakeClaudeBin(replies), env = {...process.env, HOME: path.dirname(bin), CLAUDE_BIN: bin};
  const run = (args: string[], cwd?: string) => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', env, cwd, input: ''});
  for (const [args, hint] of [[['server', '--world', 'x'], 'serve'], [['chats'], 'chat'], [['int', 'broadcast'], 'init'], [['reset'], '--reset']] as const) {
    const result = run([...args]);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, new RegExp(`did you mean "${hint}"`));
  }
  assert.equal(calls(bin).length, 0, 'no refused word reached an agent');
  const help = run(['help']);
  assert.equal(help.status, 0);
  for (const command of ['serve', 'chat', 'init']) assert.match(help.stdout, new RegExp(`agent-world ${command}`));
  for (const args of [['--help'], ['chat', '--help'], ['init', '-h'], ['serve', '--help']]) {
    const result = run(args);
    assert.equal(result.status, 0, args.join(' '));
    assert.match(result.stdout, /agent-world chat/);
  }

  const world = claudeWorld();
  for (const args of [['what', 'is', 'a', 'monorepo'], ['hello'], ['serve me a plan']]) {
    const result = run(['--world', world, ...args]);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stdout, /== done ==/);
  }
  const chatFirst = spawnSync(process.execPath, [cli, '--world', world, 'chat'], {encoding: 'utf8', env, input: 'Hi there\n'});
  assert.equal(chatFirst.status, 0, chatFirst.stderr);
  assert.match(chatFirst.stdout, /== done ==/);
});
