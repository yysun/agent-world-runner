// `llm-router init` tests: every canonical pattern is generated, then proved with agent-world-skill's
// own schema and deterministic eval script, and run end to end from a plain chat message with
// scripted fake backends on the real router. The skill clone (and its installed ajv) must be present.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {init, worldId} from '../src/init.ts';
import {startServer} from '../src/server.ts';
import {patterns} from '../src/templates/patterns.ts';
import {ROUTER, fakeBackend, runWorld} from './helpers.ts';

const skillDir = path.resolve(path.dirname(ROUTER), '..'); // <clone>/skills/agent-world
const evalScript = path.join(skillDir, 'scripts/agent-world-eval.js');
const ids = Object.keys(patterns);
const env = {...process.env, AGENT_WORLD_ROUTER: ROUTER};

function quietly<T>(fn: () => T): {value: T; out: string} {
  const log = console.log, error = console.error;
  let out = '';
  console.log = console.error = (...args: unknown[]) => { out += args.join(' ') + '\n'; };
  try { return {value: fn(), out}; } finally { console.log = log; console.error = error; }
}
const fresh = (name = 'demo') => path.join(mkdtempSync(path.join(tmpdir(), 'llm-router-init-')), name);
function generate(id: string): string {
  const dir = fresh(id);
  assert.equal(quietly(() => init(id, dir, env)).value, 0, id);
  return dir;
}

// What a well-behaved agent answers in each pattern when the user sends a plain message.
const S = '<world>pass</world>';
const happy: Record<string, Record<string, string[]>> = {
  'broadcast': {broadcaster: ['@researcher\nFacts.\n\n@critic\nRisks.\n\n@planner\nPlan.'], researcher: ['@collector\nF.'], critic: ['@collector\nR.'], planner: ['@collector\nP.'], collector: [`Merged answer.\n\n${S}`]},
  'direct-handoff': {sender: ['@receiver\nBrief.'], receiver: [`Answer.\n\n${S}`]},
  'multi-agent-fan-out': {lead: ['@qa\nQuality.\n\n@security\nSecurity.'], qa: ['@collector\nQA.'], security: ['@collector\nSec.'], collector: [`Merged review.\n\n${S}`]},
  'fan-in-collector': {researcher: ['@analyst\nFacts.'], analyst: ['@collector\nConclusions.'], collector: [`Combined.\n\n${S}`]},
  'sequential-pipeline': {intake: ['@architect\nR.'], architect: ['@builder\nD.'], builder: ['@reviewer\nB.'], reviewer: ['@final\nFixes.'], final: [`Result.\n\n${S}`]},
  'intent-router': {router: ['@ops\nRollback question.'], ops: [`Roll back with the previous release.\n\n${S}`]},
  'fsm-state-token': {
    state_router: ['[STATE=PLAN]\n@planner\nPlan it.', '[STATE=EXECUTE]\n@executor\nDo it.', '[STATE=REVIEW]\n@reviewer\nCheck it.', `[STATE=DONE]\nFinal answer.\n\n${S}`],
    planner: ['[STATE=EXECUTE]\n@state_router\nPlan.'], executor: ['[STATE=REVIEW]\n@state_router\nDone.'], reviewer: ['[STATE=DONE]\n@state_router\nApproved.'],
  },
  'debate-ping-pong-loop': {pro: ['@con\nFor.'], con: ['@pro\nAgainst.', '@judge\nStill against.'], judge: [`Verdict.\n\n${S}`]},
  'orchestrator-worker': {orchestrator: ['@worker_a\nPart A.\n\n@worker_b\nPart B.'], worker_a: ['@synthesizer\nA.'], worker_b: ['@synthesizer\nB.'], synthesizer: [`Merged.\n\n${S}`]},
  'free-mention': {coordinator: ['@critic\nCheck this.', `Final answer.\n\n${S}`], critic: ['@coordinator\nOne gap.']},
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
  test(`${id}: passes the skill's schema and eval, and a plain message runs to done`, async () => {
    const dir = generate(id);
    const world = JSON.parse(readFileSync(path.join(dir, '.agent-world/world.json'), 'utf8'));
    const skillRequire = createRequire(path.join(skillDir, '../../package.json'));
    let Ajv;
    try { Ajv = skillRequire('ajv/dist/2020'); } catch { assert.fail(`ajv is not installed in the agent-world-skill clone (${skillDir}); run npm install there`); }
    const validate = new Ajv({strict: false}).compile(JSON.parse(readFileSync(path.join(skillDir, 'world.schema.json'), 'utf8')));
    assert.ok(validate(world), JSON.stringify(validate.errors));
    assert.equal(world.workflow.type, id);
    assert.equal(world.world.id, worldId(dir));
    assert.equal(Boolean(world.workflow.parallelDispatch), ['broadcast', 'multi-agent-fan-out', 'fan-in-collector', 'orchestrator-worker'].includes(id));

    const evaluated = spawnSync(process.execPath, [evalScript], {cwd: dir, encoding: 'utf8'});
    const report = readFileSync(path.join(dir, '.agent-world/eval-runs/latest.md'), 'utf8');
    assert.equal(evaluated.status, 0, report);
    assert.match(report, /Result: PASS/);

    const stoppers = Object.keys(patterns[id].agents).filter(agent => patterns[id].agents[agent].stops);
    assert.ok(stoppers.length > 0, 'a pattern needs an agent that ends the run');
    for (const agent of Object.keys(patterns[id].agents)) {
      const text = readFileSync(path.join(dir, `.agent-world/prompts/${agent}.md`), 'utf8');
      assert.equal(text.includes('end your message with <world>pass</world>'), stoppers.includes(agent), `${agent} stop-token guidance`);
      assert.match(text, new RegExp(`You are @${agent},`));
    }
    const config = JSON.parse(readFileSync(path.join(dir, 'llm-router.json'), 'utf8'));
    assert.equal(config.router, ROUTER);
    assert.deepEqual(Object.values(config.agents), Object.keys(patterns[id].agents).map(() => ({provider: 'claude'})));

    const fake = fakeBackend(happy[id]);
    const result = await runWorld(dir, 'Plan a team offsite for twelve people.', fake.adapter);
    assert.equal(result.code, 0, result.text);
    assert.match(result.text, /final: /, result.text);
  });
}

for (const [id, {lanes, join, message}] of Object.entries(joins)) {
  test(`${id}: lanes run as one parallel batch and the join runs after every lane`, async () => {
    const fake = fakeBackend(happy[id], {delayMs: 60});
    const result = await runWorld(generate(id), message || 'Plan a team offsite.', fake.adapter);
    assert.equal(result.code, 0, result.text);
    assert.ok(fake.stats().maxActive >= 2, `lanes overlapped: ${fake.stats().maxActive}`);
    const joinAt = result.order.indexOf(join);
    for (const lane of lanes) assert.ok(result.order.indexOf(lane) >= 0 && result.order.indexOf(lane) < joinAt, `${lane} before ${join}: ${result.order}`);
  });
}

test('init refuses to overwrite and writes nothing', () => {
  for (const existing of ['.agent-world', 'llm-router.json']) {
    const dir = fresh();
    mkdirSync(dir, {recursive: true});
    if (existing === '.agent-world') mkdirSync(path.join(dir, existing)); else writeFileSync(path.join(dir, existing), '{}');
    const before = readdirSync(dir, {recursive: true}).sort();
    const {value, out} = quietly(() => init('direct-handoff', dir, env));
    assert.equal(value, 1);
    assert.match(out, /already exists; init never overwrites/);
    assert.deepEqual(readdirSync(dir, {recursive: true}).sort(), before);
  }
});

test('an unknown or missing pattern lists the patterns', () => {
  for (const pattern of ['custom-dag', 'toString', '__proto__', undefined]) {
    const dir = fresh();
    const {value, out} = quietly(() => init(pattern, dir, env));
    assert.equal(value, 1);
    for (const id of ids) assert.ok(out.includes(id), id);
    assert.equal(existsSync(dir), false);
  }
});

test('world ids are the kebab-cased folder name, with a fallback', () => {
  assert.equal(worldId('/tmp/My Trip_Plans!'), 'my-trip-plans');
  assert.equal(worldId('/tmp/___'), 'world');
});

test('the router path comes from AGENT_WORLD_ROUTER when it is set', () => {
  const custom = fresh();
  quietly(() => init('direct-handoff', custom, {...process.env, AGENT_WORLD_ROUTER: '/opt/router.js'}));
  assert.equal(JSON.parse(readFileSync(path.join(custom, 'llm-router.json'), 'utf8')).router, '/opt/router.js');
});

test('serve lists a generated world under its folder name', async () => {
  const dir = generate('direct-handoff'), server = await startServer({worlds: [dir], port: 0});
  try { assert.deepEqual(server.models, ['direct-handoff']); } finally { await server.close(); }
});
