// Hand-off visibility: the "no final answer" notice is decided only by the new message's phase and
// never fires for done, blocked, failed, interrupted or stuck runs; "is working" prints once per
// backend turn.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {startServer} from '../src/server.ts';
import {fakeBackend, makeWorld, runWorld} from './helpers.ts';

const debate = {
  pro: ['Pro case.\n\n@con\nPlease respond.'],
  con: ['Con case.\n\n@judge\nVerdict please.'],
  judge: ['Verdict text.\n<world>pass</world>'],
};
const stall = /run ended without a final answer: the last reply, from @(\w+), started no further turn/;
const working = (text: string) => text.match(/working: @\w+/g) || [];

test('lanes that never hand off to the join end with the notice and exit 0', async () => {
  const fake = fakeBackend({lead: ['Split.\n\n@a\nLane a.\n\n@b\nLane b.'], a: ['Lane a, forgot the handoff.'], b: ['Lane b, forgot it too.']});
  const result = await runWorld(makeWorld('fanout'), 'Go', fake.adapter);
  assert.equal(result.code, 0, result.text);
  assert.match(result.text, stall);
  assert.doesNotMatch(result.text, /final: /);
});

test('done, blocked, failed and interrupted runs get no notice', async () => {
  const done = await runWorld(makeWorld('debate'), 'Q', fakeBackend(debate).adapter);
  assert.equal(done.code, 0);
  const blocked = await runWorld(makeWorld('debate'), 'Q', fakeBackend({...debate, pro: ['Skip.\n\n@judge\nNow.']}).adapter);
  assert.equal(blocked.code, 2);
  const failed = await runWorld(makeWorld('debate'), 'Q', fakeBackend({...debate, con: [new Error('backend exploded')]}).adapter);
  assert.equal(failed.code, 1);
  const controller = new AbortController();
  const hanging = fakeBackend(debate, {hang: new Set(['con'])});
  const interrupted = runWorld(makeWorld('debate'), 'Q', hanging.adapter, undefined, controller.signal);
  while (!hanging.calls.some(call => call.agent === 'con')) await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  assert.equal((await interrupted).code, 1);
  for (const run of [done, blocked, failed, await interrupted]) assert.doesNotMatch(run.text, stall);
});

test('a stuck run gets no notice', async () => {
  // The router reports turns this runner never received (another host dispatched them).
  const ghost = (router: any) => ({...router, completeTurn: async (...args: any[]) => {
    const next = await router.completeTurn(...args);
    return next?.type === 'agent_instruction' && next.agent === 'judge' ? {type: 'idle', awaitingTurns: ['turn_ghost']} : next;
  }});
  const stuck = await runWorld(makeWorld('debate'), 'Q', fakeBackend(debate).adapter, ghost);
  assert.equal(stuck.code, 1, stuck.text);
  assert.match(stuck.text, /waiting for turns this runner does not have/);
  assert.doesNotMatch(stuck.text, stall);
});

test('an early lane dropping its join handoff is not a stall when the last lane completes the join', async () => {
  const fake = fakeBackend({lead: ['Split.\n\n@a\nLane a.\n\n@b\nLane b.'], a: ['@collector\nLane a.'],
    b: [async () => { await new Promise(resolve => setTimeout(resolve, 120)); return '@collector\nLane b.'; }], collector: ['Merged.\n<world>pass</world>']});
  const result = await runWorld(makeWorld('fanout'), 'Go', fake.adapter);
  assert.equal(result.code, 0, result.text);
  assert.match(result.text, /final: Merged/);
  assert.doesNotMatch(result.text, stall);
});

test('a recovered run reaching done does not hide a stall of the new message', async () => {
  const dir = makeWorld('debate');
  const fake = fakeBackend({pro: [debate.pro[0], 'An answer with no handoff.'], con: [new Error('boom'), debate.con[0]], judge: debate.judge});
  assert.equal((await runWorld(dir, 'First', fake.adapter)).code, 1);
  const next = await runWorld(dir, 'Second', fake.adapter);
  assert.match(next.text, /finishing 1 saved turn/);
  assert.match(next.text, /final: Verdict text/); // the recovered earlier run reached done
  assert.match(next.text, stall);
  assert.equal(stall.exec(next.text)![1], 'pro');
});

test('"is working" prints once per backend turn, once across a lost-session retry, and not for a saved answer', async () => {
  const dir = makeWorld('debate', (_world, config) => { config.agents.pro = {provider: 'claude', model: 'sonnet'}; });
  const fake = fakeBackend(debate);
  const first = await runWorld(dir, 'Q', fake.adapter);
  assert.deepEqual(working(first.text), ['working: @pro', 'working: @con', 'working: @judge']);
  assert.match(first.text, /working: @pro \(claude\/sonnet\)/);
  const lost = fakeBackend(debate, {lost: new Set(['fake-pro-1'])});
  const retried = await runWorld(dir, 'Q2', lost.adapter);
  assert.match(retried.text, /lost its earlier memory/);
  assert.equal(working(retried.text).filter(line => line === 'working: @pro').length, 1);

  const saved = makeWorld('debate'), backend = fakeBackend(debate);
  let failOnce = true;
  const flaky = (router: any) => ({...router, completeTurn: (...args: any[]) => {
    if (failOnce && backend.calls.at(-1)?.agent === 'con') { failOnce = false; return Promise.reject(new Error('router failed')); }
    return router.completeTurn(...args);
  }});
  await runWorld(saved, 'Q', backend.adapter, flaky);
  const recovered = await runWorld(saved, 'Q2', backend.adapter);
  assert.match(recovered.text, /completing the saved answer of @con/);
  assert.equal(working(recovered.text).filter(line => line === 'working: @con').length, 1); // only the new message's turn
});

test('serve puts the notice in the reply text and leaves out "is working"', async () => {
  const fake = fakeBackend({...debate, pro: ['An answer with no handoff.']});
  const server = await startServer({worlds: [makeWorld('debate')], port: 0, adapters: () => ({claude: fake.adapter, codex: fake.adapter})});
  try {
    const reply = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({model: 'debate', messages: [{role: 'user', content: 'Q'}]})});
    const content = (await reply.json()).choices[0].message.content;
    assert.match(content, /> run ended without a final answer: the last reply, from @pro/);
    assert.doesNotMatch(content, /is working/);
  } finally { await server.close(); }
});
