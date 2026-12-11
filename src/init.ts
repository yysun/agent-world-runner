// agent-world-runner init <pattern>: writes a runnable world for one of the canonical agent-world workflow
// patterns: .agent-world/world.json, one prompt per agent, and agent-world-runner.json with every agent on
// Claude. It never overwrites: an existing .agent-world/ or agent-world-runner.json stops it before anything
// is written, so old router state never mixes with a new world.
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {patterns, type Pattern} from './templates/patterns.ts';

const stopToken = '<world>pass</world>';

export const patternList = () => Object.entries(patterns).map(([id, p]) => `  ${id.padEnd(22)} ${p.description}`).join('\n');
export const worldId = (dir: string) => path.basename(path.resolve(dir)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'world';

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

// Returns the process exit code; prints what it wrote or why it refused.
export function init(type: string | undefined, dir: string): number {
  const pattern = type && Object.hasOwn(patterns, type) ? patterns[type] : undefined;
  if (!type || !pattern) {
    console.error(`${type ? `unknown pattern "${type}"` : 'usage: agent-world-runner init <pattern> [--dir <dir>]'}; patterns:\n${patternList()}`);
    return 1;
  }
  const target = path.resolve(dir), worldDir = path.join(target, '.agent-world'), configFile = path.join(target, 'agent-world-runner.json');
  const existing = [worldDir, configFile].find(file => existsSync(file));
  if (existing) { console.error(`error: ${existing} already exists; init never overwrites. Choose an empty folder with --dir.`); return 1; }

  const id = worldId(target);
  mkdirSync(path.join(worldDir, 'prompts'), {recursive: true});
  const written: string[] = [];
  const write = (file: string, text: string) => { writeFileSync(file, text); written.push(path.relative(process.cwd(), file) || file); };
  write(path.join(worldDir, 'world.json'), JSON.stringify(worldJson(id, type, pattern), null, 2) + '\n');
  for (const name of Object.keys(pattern.agents)) write(path.join(worldDir, 'prompts', `${name}.md`), prompt(name, pattern, type));
  const agents = Object.fromEntries(Object.keys(pattern.agents).map(name => [name, {provider: 'claude'}]));
  write(configFile, JSON.stringify({agents}, null, 2) + '\n');

  console.log(`created world "${id}" (${type}):\n${written.map(file => `  ${file}`).join('\n')}`);
  console.log(`next: edit providers in agent-world-runner.json (claude, codex or agent-cli, optionally a model), then\n  agent-world-runner chat --world ${path.relative(process.cwd(), target) || '.'}`);
  return 0;
}
