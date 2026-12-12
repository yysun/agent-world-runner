// Exercise opt-in routing through the runner with fresh fixture copies and scripted replies.
// No sessions, state files or backend calls are shared with the example worlds.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fakeBackend, makeWorld, runWorld} from './helpers.ts';
import {createRouterClient} from '../src/router-client.ts';

function review(limit = 10) {
  return makeWorld('debate', w => {
    w.world.turnLimit = limit;
    w.workflow = {type: 'custom-dag', routing: 'guided', entry: 'writer',
      edges: {human: ['writer'], writer: ['reviewer'], reviewer: ['writer', 'publisher'], publisher: []},
      nodes: {writer: {agent: 'pro'}, reviewer: {agent: 'con'}, publisher: {agent: 'judge'}}};
  });
}

const parallel = (limit = 12) => makeWorld('fanout', w => {
  w.workflow.routing = 'deterministic';
  w.world.turnLimit = limit;
});

for (const first of ['a', 'b']) {
  test(`both results reach the collector once with ${first} first`, async () => {
    const dir = parallel();
    const lane = (id: string) => async () => {
      if (first !== id) await new Promise(resolve => setTimeout(resolve, 30));
      return `findings from ${id}`;
    };
    const fake = fakeBackend({lead: ['@a\n@unknown\nReview this.'], a: [lane('a')], b: [lane('b')], collector: ['Merged']});
    const r = await runWorld(dir, 'Go', fake.adapter);
    assert.equal(r.code, 0, r.text);
    assert.deepEqual(r.order, ['lead', first, first === 'a' ? 'b' : 'a', 'collector']);
    assert.match(r.text, /final: Merged/);
    for (const id of ['a', 'b']) assert.ok(fake.calls.at(-1)!.text.includes('findings from ' + id));
  });
}

test('guided rejection returns feedback and only the approved revision reaches publication', async () => {
  const fake = fakeBackend({pro: ['Draft one', 'Draft two'], con: ['@pro\nFix the totals.', '@judge\nPublish draft two.'], judge: ['Published']});
  const r = await runWorld(review(), 'Go', fake.adapter);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.order, ['pro', 'con', 'pro', 'con', 'judge']);
  assert.match(fake.calls[2].text, /Fix the totals/);
  assert.match(fake.calls[3].text, /Draft two/);
  assert.doesNotMatch(fake.calls[3].text, /Draft one/);
  assert.match(fake.calls[4].text, /Draft two/);
  assert.match(r.text, /final: Published/);
});

for (const [decision, code] of [
  ['No decision', 'missing_handoff'], ['@pro\n@judge', 'ambiguous_handoff'],
  ['@judge @pro', 'ambiguous_handoff'], ['@pro\n@typo', 'ambiguous_handoff'],
  ['@typo', 'unknown_mention_target'], ['@con', 'workflow_edge_blocked'],
  ['<world>TO: judge, pro</world>', 'ambiguous_handoff'],
  ['@judge\n<world>pass</world>', 'clarification_required'],
]) {
  test(`guided decision ${JSON.stringify(decision)} blocks as ${code}`, async () => {
    const fake = fakeBackend({pro: ['Draft'], con: [decision]});
    const r = await runWorld(review(), 'Go', fake.adapter);
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, new RegExp(code));
    assert.deepEqual(r.order, ['pro', 'con']);
    assert.doesNotMatch(r.text, /final:/);
  });
}

test('review exhaustion never implies approval', async () => {
  const fake = fakeBackend({pro: ['Draft'], con: ['@pro\nTry again']});
  const r = await runWorld(review(4), 'Go', fake.adapter);
  assert.deepEqual(r.order, ['pro', 'con', 'pro', 'con']);
  assert.equal(r.code, 2);
  assert.match(r.text, /turn_limit_reached/);
  assert.doesNotMatch(r.text, /final:/);
});

test('a limited parallel batch cannot overspend or leak pending siblings to the next request', async () => {
  const dir = parallel(2);
  for (const question of ['First', 'Second']) {
    const fake = fakeBackend({lead: ['Plan'], a: ['Facts'], b: ['Notes']});
    const r = await runWorld(dir, question, fake.adapter);
    assert.deepEqual(r.order, ['lead', 'a']);
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, /turn_limit_reached/);
  }
});

test('clarification halts without approval, a new request starts over and terminal text is preserved', async () => {
  const dir = review();
  const fake = fakeBackend({pro: ['Which item? <world>pass</world>', 'The new draft'], con: ['<world>TO: judge</world>'], judge: ['@pro contributed.']});
  const r = await runWorld(dir, 'Hi', fake.adapter);
  assert.deepEqual(r.order, ['pro']);
  assert.equal(r.code, 2);
  assert.match(r.text, /clarification_required/);
  assert.doesNotMatch(r.text, /final:/);
  const retry = await runWorld(dir, 'Review item 1', fake.adapter);
  assert.deepEqual(retry.order, ['pro', 'con', 'judge']);
  assert.match(retry.text, /final: @pro contributed/);
});

test('deterministic joins reconsider earlier edges when a required input has no outgoing edge', async () => {
  const dir = makeWorld('fanout', w => {
    w.workflow.routing = 'deterministic';
    w.workflow.edges.b = [];
    w.workflow.parallelDispatch = false;
  });
  const fake = fakeBackend({lead: ['Plan'], a: ['First'], b: ['Second'], collector: ['Answer']});
  const r = await runWorld(dir, 'Go', fake.adapter);
  assert.deepEqual(r.order, ['lead', 'a', 'b', 'collector']);
  assert.match(r.text, /final: Answer/);
});

test('explicit mode, shape and limit errors precede any provider call', async () => {
  for (const change of [{routing: 'automatic'}, {routing: null}, {routing: 'free-mention'},
    {routing: 'guided', type: 'free-mention'}, {routing: 'deterministic', edges: {pro: 'con'}}, {routing: 'guided', limit: 0}]) {
    const dir = makeWorld('debate', w => {
      Object.assign(w.workflow, change);
      w.world.turnLimit = change.limit ?? 8;
    });
    const fake = fakeBackend({});
    const r = await runWorld(dir, 'Go', fake.adapter);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /Invalid Agent World config/);
    assert.equal(fake.calls.length, 0);
  }
});

test('router file-host guidance describes the automatic step and guided fork', async () => {
  const router = createRouterClient(review());
  const writer = await router.user('Start');
  assert.match(writer.hostInstruction, /advances automatically/);
  const reviewer = await router.completeTurn(writer.turnId, 'Draft');
  assert.match(reviewer.hostInstruction, /Choose exactly one/);
});

test('a human mention cannot start a collector before its required work', async () => {
  const dir = makeWorld('fanout', w => {
    w.workflow.routing = 'deterministic';
    w.workflow.edges.human = ['lead', 'collector'];
  });
  const fake = fakeBackend({lead: ['Plan'], a: ['A'], b: ['B'], collector: ['Combined']});
  const r = await runWorld(dir, '@lead\n@collector', fake.adapter);
  assert.deepEqual(r.order, ['lead', 'a', 'b', 'collector']);
  assert.match(r.text, /final: Combined/);
});

test('parallel host denial runs once and waits for actual work before collecting', async () => {
  const fake = fakeBackend({lead: ['Plan'], a: ['```agent-world-host-action\n{"kind":"check"}\n```', 'After denial'],
    b: ['Second lane'], collector: ['Combined']});
  const r = await runWorld(parallel(), 'Go', fake.adapter);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.order, ['lead', 'a', 'b', 'a', 'collector']);
  assert.equal(r.lines.filter(line => line.includes('asked for host action')).length, 1);
  assert.match(fake.calls.at(-1)!.text, /After denial/);
  assert.match(r.text, /final: Combined/);
});

test('budget-deferred branches are not lost turns', async () => {
  const dir = makeWorld('fanout', w => {
    w.workflow.routing = 'deterministic';
    w.world.turnLimit = 3;
    w.workflow.nodes.extra = {agent: 'b'};
    w.workflow.edges.lead.push('extra');
    w.workflow.edges.extra = ['collector'];
    w.workflow.nodes.collector.requires.push('extra');
  });
  const fake = fakeBackend({lead: ['Plan'], a: ['A'], b: ['B']});
  const r = await runWorld(dir, 'Go', fake.adapter);
  assert.equal(r.code, 2, r.text);
  assert.equal(r.order.length, 3);
  assert.match(r.text, /turn_limit_reached/);
  assert.doesNotMatch(r.text, /--reset/);
});

test('an email address in a review decision is ordinary text', async () => {
  const fake = fakeBackend({pro: ['Draft'], con: ['@judge Include person@example.org.'], judge: ['Published']});
  const r = await runWorld(review(), 'Go', fake.adapter);
  assert.match(r.text, /final: Published/);
});
