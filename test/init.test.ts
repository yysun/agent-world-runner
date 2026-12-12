// `agent-world-runner init` tests: every canonical pattern is generated, loaded by the router, proved with
// its routing cases run against the router, and run end to end from a plain chat message with
// scripted fake backends.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {init, worldId} from '../src/init.ts';
import {startServer} from '../src/server.ts';
import {patterns} from '../src/templates/patterns.ts';
import {loadConfig as routerLoadConfig, route} from '../src/router/agent-world-router.cjs';
import {fakeBackend, runWorld} from './helpers.ts';

const ids = Object.keys(patterns);

// Runs one pattern routing case on a scratch state file: reset, the `given` steps, an optional
// `input` step, an optional `complete`, then checks `expect` (type, agent, workflowNode, code). A complete step needs a pending
// agent_instruction, and its `agent`, when given, must be the pending one.
function runCase(configPath: string, item: any): string | undefined {
  const scratch = mkdtempSync(path.join(tmpdir(), 'agent-world-runner-case-')), statePath = path.join(scratch, 'state.json');
  const call = (request: object) => route({configPath, statePath, ...request} as any);
  const describe = (r: any) => r ? `type=${r.type} agent=${r.agent ?? '-'} node=${r.workflow?.node ?? '-'} code=${r.code ?? '-'}` : '(none)';
  const complete = (step: any, current: any) => {
    if (current?.type !== 'agent_instruction') throw new Error(`complete needs a pending turn, got ${describe(current)}`);
    if (step.agent && current.agent !== step.agent) throw new Error(`expected pending @${step.agent}, got ${describe(current)}`);
    return call({command: 'complete', turnId: current.turnId, content: step.content});
  };
  try {
    call({command: 'reset'});
    let current: any;
    const step = (s: any) => { current = s.command === 'user' ? call({command: 'user', content: s.content}) : complete(s, current); };
    for (const s of item.given || []) step(s);
    if (item.input) step(item.input);
    if (item.complete) current = complete(item.complete, current);
    const expect = item.expect || {};
    for (const [key, actual] of [['type', current?.type], ['agent', current?.agent], ['workflowNode', current?.workflow?.node], ['code', current?.code]]) {
      if (expect[key as string] !== undefined && expect[key as string] !== actual) return `${item.name}: expected ${key} ${expect[key as string]}, got ${describe(current)}`;
    }
  } catch (error) {
    return `${item.name}: ${(error as Error).message}`;
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}

function quietly<T>(fn: () => T): {value: T; out: string} {
  const log = console.log, error = console.error;
  let out = '';
  console.log = console.error = (...args: unknown[]) => { out += args.join(' ') + '\n'; };
  try { return {value: fn(), out}; } finally { console.log = log; console.error = error; }
}
const fresh = (name = 'demo') => path.join(mkdtempSync(path.join(tmpdir(), 'agent-world-runner-init-')), name);
function generate(id: string): string {
  const dir = fresh(id);
  assert.equal(quietly(() => init(id, dir)).value, 0, id);
  return dir;
}

// What a well-behaved agent answers in each pattern when the user sends a plain message.
const S = '<world>pass</world>';
const happy: Record<string, Record<string, string[]>> = {
  'broadcast': {broadcaster: ['Plan.'], researcher: ['Facts.'], critic: ['Risks.'], planner: ['Plan.'], collector: ['Merged answer.']},
  'direct-handoff': {sender: ['Brief.'], receiver: ['Answer.']},
  'multi-agent-fan-out': {lead: ['Tasks.'], qa: ['QA.'], security: ['Security.'], collector: ['Merged review.']},
  'fan-in-collector': {researcher: ['Facts.'], analyst: ['Conclusions.'], collector: ['Combined.']},
  'sequential-pipeline': {intake: ['@final\nRequirements.'], architect: ['Design.'], builder: ['Build.'], reviewer: ['Fixes.'], final: ['Result.']},
  'intent-router': {router: ['@ops\nRollback question.'], ops: [`Roll back with the previous release.\n\n${S}`]},
  'fsm-state-token': {
    state_router: ['[STATE=PLAN]\n@planner\nPlan it.', '[STATE=EXECUTE]\n@executor\nDo it.', '[STATE=REVIEW]\n@reviewer\nCheck it.', `[STATE=DONE]\nFinal answer.\n\n${S}`],
    planner: ['[STATE=EXECUTE]\n@state_router\nPlan.'], executor: ['[STATE=REVIEW]\n@state_router\nDone.'], reviewer: ['[STATE=DONE]\n@state_router\nApproved.'],
  },
  'debate-ping-pong-loop': {pro: ['For.', 'Rebuttal.'], con: ['@pro\nAgainst.', '@judge\nStill against.'], judge: [`Verdict.\n\n${S}`]},
  'orchestrator-worker': {orchestrator: ['Tasks.'], worker_a: ['A.'], worker_b: ['B.'], synthesizer: ['Merged.']},
  'free-mention': {coordinator: ['@researcher\nFind costs.', `Final answer.\n\n${S}`], researcher: ['@critic\nCheck the estimate.'], critic: ['@coordinator\nOne gap.']},
};
const joins: Record<string, {lanes: string[]; join: string; message?: string}> = {
  'broadcast': {lanes: ['researcher', 'critic', 'planner'], join: 'collector'},
  'multi-agent-fan-out': {lanes: ['qa', 'security'], join: 'collector'},
  'orchestrator-worker': {lanes: ['worker_a', 'worker_b'], join: 'synthesizer'},
  'fan-in-collector': {lanes: ['researcher', 'analyst'], join: 'collector', message: '@researcher\nGather facts.\n\n@analyst\nAnalyse the options.'},
};

test('the ten canonical patterns are offered', () => {
  assert.deepEqual([...ids].sort(), ['broadcast', 'debate-ping-pong-loop', 'direct-handoff', 'fan-in-collector', 'free-mention', 'fsm-state-token',
    'intent-router', 'multi-agent-fan-out', 'orchestrator-worker', 'sequential-pipeline']);
  assert.deepEqual(Object.keys(happy).sort(), [...ids].sort());
});

for (const id of ids) {
  test(`${id}: the router loads it, its routing cases pass, and a plain message runs to done`, async () => {
    const dir = generate(id), worldFile = path.join(dir, '.agent-world/world.json');
    const world = JSON.parse(readFileSync(worldFile, 'utf8'));
    assert.doesNotThrow(() => routerLoadConfig(worldFile));
    assert.equal(world.workflow.type, id);
    assert.equal(world.world.id, worldId(dir));
    assert.equal(Boolean(world.workflow.parallelDispatch), ['broadcast', 'multi-agent-fan-out', 'fan-in-collector', 'orchestrator-worker'].includes(id));

    const mode = id === 'free-mention' ? 'free-mention' :
      ['intent-router', 'fsm-state-token', 'debate-ping-pong-loop'].includes(id) ? 'guided' : 'deterministic';
    assert.equal(world.workflow.routing, mode);
    // The previous cases describe worlds created before routing was introduced.
    const legacy = path.join(dir, '.agent-world/legacy.json');
    const {routing, ...workflow} = world.workflow;
    writeFileSync(legacy, JSON.stringify({...world, workflow}));
    assert.ok(patterns[id].cases.length > 0);
    assert.deepEqual(patterns[id].cases.map(item => runCase(legacy, item)).filter(Boolean), []);
    assert.equal(existsSync(path.join(dir, '.agent-world/world.eval.md')), false);

    for (const agent of Object.keys(patterns[id].agents)) {
      const text = readFileSync(path.join(dir, `.agent-world/prompts/${agent}.md`), 'utf8');
      assert.match(text, new RegExp(`You are @${agent},`));
      assert.match(text, /Never run tools directly/);
      if (mode === 'free-mention') assert.equal(world.agents[agent].contextScope, 'global');
    }
    const config = JSON.parse(readFileSync(path.join(dir, 'agent-world-runner.json'), 'utf8'));
    assert.equal(config.router, undefined);
    assert.deepEqual(Object.values(config.agents), Object.keys(patterns[id].agents).map(() => ({provider: 'claude'})));

    const fake = fakeBackend(happy[id]);
    const result = await runWorld(dir, 'Plan a team offsite for twelve people.', fake.adapter);
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /final: /, result.text);
    assert.deepEqual([...result.order].sort(), Object.entries(happy[id]).flatMap(([agent, replies]) => replies.map(() => agent)).sort());
    if (mode === 'deterministic') assert.deepEqual(result.order, Object.keys(happy[id]));
    if (mode === 'free-mention') {
      assert.deepEqual(result.order, ['coordinator', 'researcher', 'critic', 'coordinator']);
      assert.match(fake.calls[2].text, /Find costs/);
    }
    for (const call of fake.calls) {
      const count = world.workflow.edges[call.agent]?.length || 0;
      const expected = mode === 'free-mention' ? /Address one peer/ : count === 0 ? /finishes automatically/ :
        mode === 'guided' && count > 1 ? /Choose exactly one/ : /advances automatically/;
      for (const prompt of [call.systemPrompt, call.text]) {
        assert.match(prompt, expected);
        assert.doesNotMatch(prompt, /If you hand off, mention each target/);
      }
    }
  });
}

for (const [id, {lanes, join, message}] of Object.entries(joins)) {
  test(`${id}: lanes run as one parallel batch and the join runs after every lane`, async () => {
    const fake = fakeBackend(happy[id], {delayMs: 60});
    const result = await runWorld(generate(id), message || 'Plan a team offsite.', fake.adapter);
    assert.equal(result.code, 0, result.text);
    assert.ok(fake.stats().maxActive >= 2, `lanes overlapped: ${fake.stats().maxActive}`);
    const joinAt = result.order.indexOf(join);
    assert.equal(result.order.filter(agent => agent === join).length, 1);
    for (const lane of lanes) assert.equal(result.order.filter(agent => agent === lane).length, 1);
    for (const lane of lanes) assert.ok(result.order.indexOf(lane) >= 0 && result.order.indexOf(lane) < joinAt, `${lane} before ${join}: ${result.order}`);
  });
}

test('init refuses to overwrite and writes nothing', () => {
  for (const existing of ['.agent-world', 'agent-world-runner.json']) {
    const dir = fresh();
    mkdirSync(dir, {recursive: true});
    if (existing === '.agent-world') mkdirSync(path.join(dir, existing)); else writeFileSync(path.join(dir, existing), '{}');
    const before = readdirSync(dir, {recursive: true}).sort();
    const {value, out} = quietly(() => init('direct-handoff', dir));
    assert.equal(value, 1);
    assert.match(out, /already exists; init never overwrites/);
    assert.deepEqual(readdirSync(dir, {recursive: true}).sort(), before);
  }
});

test('an unknown or missing pattern lists the patterns', () => {
  for (const pattern of ['custom-dag', 'toString', '__proto__', undefined]) {
    const dir = fresh();
    const {value, out} = quietly(() => init(pattern, dir));
    assert.equal(value, 1);
    for (const id of ids) assert.ok(out.includes(id), id);
    assert.equal(existsSync(dir), false);
  }
});

test('world ids are the kebab-cased folder name, with a fallback', () => {
  assert.equal(worldId('/tmp/My Trip_Plans!'), 'my-trip-plans');
  assert.equal(worldId('/tmp/___'), 'world');
});

test('serve lists a generated world under its folder name', async () => {
  const dir = generate('direct-handoff'), server = await startServer({worlds: [dir], port: 0});
  try { assert.deepEqual(server.models, ['direct-handoff']); } finally { await server.close(); }
});

test('free discussion requires an explicit peer or finish and respects the turn limit', async () => {
  for (const [answer, code] of [['No decision', 'missing_handoff'], ['@critic', 'turn_limit_reached'],
    ['@critic\n<world>pass</world>', 'ambiguous_handoff']]) {
    const fake = fakeBackend({coordinator: ['@researcher'], researcher: [answer], critic: ['@researcher']});
    const result = await runWorld(generate('free-mention'), 'Discuss.', fake.adapter);
    assert.equal(result.code, 2, result.text);
    assert.match(result.text, new RegExp(code));
    assert.equal(result.order.length, code === 'turn_limit_reached' ? 8 : 2);
  }
});
