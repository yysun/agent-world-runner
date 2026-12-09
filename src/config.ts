// Loads llm-router.json and checks it against the world's agents before any router or backend call.
// world.json is read only to list agents and map display names to ids; it is never written.
import {readFileSync} from 'node:fs';
import path from 'node:path';

export type Provider = 'claude' | 'codex' | 'agent-cli';
export type AgentConfig = {provider: Provider; model?: string};
export type Config = {world: string; router: string; agents: Record<string, AgentConfig>; names: Record<string, string>};

export class ConfigError extends Error {}
const providers = ['claude', 'codex', 'agent-cli'];

// agent-cli's LLM providers and the variables each needs. agent-cli has a default model only for openai;
// for azure the model name is the deployment name; ollama needs no key (OLLAMA_BASE_URL defaults to local).
export const agentCliKeys: Record<string, string[]> = {openai: ['OPENAI_API_KEY'], anthropic: ['ANTHROPIC_API_KEY'],
  google: ['GOOGLE_API_KEY'], azure: ['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_RESOURCE_NAME'], ollama: []};
// `<provider>/<model>`, split on the first `/` (a model name may contain `/`); no model means openai's default.
export function splitAgentCliModel(model = 'openai') {
  const at = model.indexOf('/');
  return at < 0 ? {provider: model.toLowerCase(), model: ''} : {provider: model.slice(0, at).toLowerCase(), model: model.slice(at + 1)};
}

function readJson(file: string): any {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new ConfigError(`cannot read ${file}: ${(error as Error).message}`); }
}

export function loadConfig(world: string, env: NodeJS.ProcessEnv = process.env): Config {
  const raw = readJson(path.join(world, 'llm-router.json'));
  const worldJson = readJson(path.join(world, '.agent-world', 'world.json'));
  const routerPath = raw.router || env.AGENT_WORLD_ROUTER;
  if (typeof routerPath !== 'string' || !routerPath) throw new ConfigError('llm-router.json needs "router" (or set AGENT_WORLD_ROUTER)');
  const agents: Record<string, AgentConfig> = {}, names: Record<string, string> = {};
  for (const [id, agent] of Object.entries<any>(worldJson.agents || {})) {
    names[id.toLowerCase()] = id;
    if (typeof agent?.name === 'string') names[agent.name.toLowerCase()] = id;
    const entry = raw.agents?.[id];
    if (!entry) throw new ConfigError(`agent "${id}" in world.json has no entry in llm-router.json`);
    if (entry.provider === 'ollama') throw new ConfigError(`agent "${id}": provider "ollama" is no longer supported; use ${providers.join(', ')} (agent-cli runs ollama/<model>)`);
    if (!providers.includes(entry.provider)) throw new ConfigError(`agent "${id}": provider must be one of ${providers.join(', ')}`);
    if (entry.model !== undefined && (typeof entry.model !== 'string' || !/^[\w.:/-]{1,100}$/.test(entry.model))) throw new ConfigError(`agent "${id}": invalid model`);
    if (entry.provider === 'agent-cli') {
      // The id names the agent's workspace folder.
      if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ConfigError(`agent "${id}": an agent-cli agent id may use only letters, digits, - and _`);
      const llm = splitAgentCliModel(entry.model);
      if (!Object.hasOwn(agentCliKeys, llm.provider)) throw new ConfigError(`agent "${id}": agent-cli model must start with ${Object.keys(agentCliKeys).join(', ')}`);
      if (!llm.model && (llm.provider !== 'openai' || entry.model?.includes('/'))) throw new ConfigError(`agent "${id}": agent-cli model needs a model name, like ${llm.provider}/<model>`);
    }
    agents[id] = {provider: entry.provider, model: entry.model};
  }
  if (!Object.keys(agents).length) throw new ConfigError('world.json defines no agents');
  return {world, router: path.resolve(world, routerPath), agents, names};
}

// The router names agents by display name when one is set; config and sessions are keyed by id.
export function agentId(config: Config, name: string): string {
  const id = config.names[String(name).toLowerCase()];
  if (!id) throw new ConfigError(`router returned unknown agent "${name}"`);
  return id;
}
