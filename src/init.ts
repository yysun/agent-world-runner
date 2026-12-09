// llm-router init <pattern>: writes a runnable world for one of agent-world-skill's canonical workflow
// patterns: .agent-world/world.json, one prompt per agent, a world.eval.md contract for the skill's
// deterministic eval script, and llm-router.json with every agent on Claude. It never overwrites:
// an existing .agent-world/ or llm-router.json stops it before anything is written, so old router
// state or eval files never mix with a new world.
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {patterns, type Pattern} from './templates/patterns.ts';

const stopToken = '<world>pass</world>';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const patternList = () => Object.entries(patterns).map(([id, p]) => `  ${id.padEnd(22)} ${p.description}`).join('\n');
export const worldId = (dir: string) => path.basename(path.resolve(dir)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'world';

// AGENT_WORLD_ROUTER if set, else a sibling agent-world-skill clone next to this llm-router checkout.
export function findRouter(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.AGENT_WORLD_ROUTER) return path.resolve(env.AGENT_WORLD_ROUTER);
  const sibling = path.resolve(repo, '../agent-world-skill/skills/agent-world/scripts/agent-world-router.js');
  return existsSync(sibling) ? sibling : undefined;
}

function prompt(id: string, pattern: Pattern, type: string): string {
  const agent = pattern.agents[id], peers = Object.keys(pattern.agents).filter(other => other !== id);
  const stopping = Object.keys(pattern.agents).filter(other => pattern.agents[other].stops).map(other => '@' + other);
  const stoppers = `${stopping.join(', ')} ${stopping.length === 1 ? 'finishes' : 'finish'}`;
  const handoff = type === 'free-mention'
    ? `Either hand off to one peer (${peers.map(p => '@' + p).join(' or ')}) with a single mention at the start of its own line, or, when the user's request is fully answered, end your message with ${stopToken}. Never do both in one message, and never mention @human or @user; to answer the user, end with ${stopToken}.`
    : agent.handoff;
  return [
    `# @${id}`, '',
    `You are @${id}, ${agent.role} in ${/^[aeiou]/.test(type) ? 'an' : 'a'} ${type} workflow.`, '',
    `Your task: ${agent.task}`, '',
    handoff, '',
    'Rules:',
    '- Hand off only with a paragraph-start @mention: the agent\'s @name at the start of its own line, followed by what it should do. Mention only the agents named above.',
    '- Never run tools directly; you have no tools. Work only from the messages you receive.',
    agent.stops
      ? `- When the work is complete, end your message with ${stopToken} to finish the run.`
      : `- Do not write ${stopToken}; only ${stoppers} the run.`,
    '',
  ].join('\n');
}

function worldJson(id: string, type: string, pattern: Pattern) {
  const nodes: Record<string, object> = {}, agents: Record<string, object> = {};
  for (const [name, agent] of Object.entries(pattern.agents)) {
    nodes[name] = {agent: name, instruction: agent.task, ...(agent.requires ? {requires: agent.requires} : {})};
    agents[name] = {role: agent.role, promptPath: `prompts/${name}.md`, contextScope: agent.scope};
  }
  return {
    world: {id, name: id, stopToken, turnLimit: pattern.turnLimit, mode: 'host_delegated'},
    workflow: {type, entry: pattern.entry, entryAgent: pattern.entry, ...(pattern.parallel ? {parallelDispatch: true} : {}), nodes, edges: pattern.edges},
    agents,
  };
}

function evalContract(type: string, pattern: Pattern): string {
  return [
    `# Eval contract: ${type}`, '',
    'Target config: `.agent-world/world.json`', '',
    `Workflow pattern: \`${type}\` — ${pattern.description}.`, '',
    '## Deterministic checks', '',
    '- world.json is valid JSON and the router loads it; every edge, node and `requires` reference exists.',
    '- Every agent uses `promptPath` and every prompt file exists.',
    '- Prompts describe paragraph-start @mentions and forbid running tools directly.',
    `- Final prompts end the run with ${stopToken}.`, '',
    '## Routing cases', '',
    ...pattern.cases.flatMap(c => ['```json', JSON.stringify(c, null, 2), '```', '']),
    ...(pattern.note ? ['## Notes', '', pattern.note, ''] : []),
  ].join('\n');
}

// Returns the process exit code; prints what it wrote or why it refused.
export function init(type: string | undefined, dir: string, env: NodeJS.ProcessEnv = process.env): number {
  const pattern = type && Object.hasOwn(patterns, type) ? patterns[type] : undefined;
  if (!type || !pattern) {
    console.error(`${type ? `unknown pattern "${type}"` : 'usage: llm-router init <pattern> [--dir <dir>]'}; patterns:\n${patternList()}`);
    return 1;
  }
  const target = path.resolve(dir), worldDir = path.join(target, '.agent-world'), configFile = path.join(target, 'llm-router.json');
  const existing = [worldDir, configFile].find(file => existsSync(file));
  if (existing) { console.error(`error: ${existing} already exists; init never overwrites. Choose an empty folder with --dir.`); return 1; }

  const id = worldId(target), router = findRouter(env);
  mkdirSync(path.join(worldDir, 'prompts'), {recursive: true});
  const written: string[] = [];
  const write = (file: string, text: string) => { writeFileSync(file, text); written.push(path.relative(process.cwd(), file) || file); };
  write(path.join(worldDir, 'world.json'), JSON.stringify(worldJson(id, type, pattern), null, 2) + '\n');
  for (const name of Object.keys(pattern.agents)) write(path.join(worldDir, 'prompts', `${name}.md`), prompt(name, pattern, type));
  write(path.join(worldDir, 'world.eval.md'), evalContract(type, pattern));
  const agents = Object.fromEntries(Object.keys(pattern.agents).map(name => [name, {provider: 'claude'}]));
  write(configFile, JSON.stringify({...(router ? {router} : {}), agents}, null, 2) + '\n');

  console.log(`created world "${id}" (${type}):\n${written.map(file => `  ${file}`).join('\n')}`);
  if (!router) console.log('notice: agent-world-skill\'s router was not found; set "router" in llm-router.json or AGENT_WORLD_ROUTER to agent-world-router.js');
  console.log(`next: edit providers in llm-router.json (claude, codex or agent-cli, optionally a model), then\n  llm-router chat --world ${path.relative(process.cwd(), target) || '.'}`);
  return 0;
}
