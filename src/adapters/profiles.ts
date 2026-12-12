// Subscription CLI profiles outlive worlds. Never follow a profile symlink into personal history.
import {lstatSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {BackendError, type Adapter} from './common.ts';

export function profileDir(provider: 'codex' | 'claude', env: NodeJS.ProcessEnv): string {
  const home = env.HOME ?? homedir();
  if (!path.isAbsolute(home)) throw new BackendError('PROFILE_UNAVAILABLE: expected an absolute home directory');
  const root = path.join(home, '.agent-world-profiles'), dir = path.join(root, provider);
  try {
    for (const folder of [root, dir]) {
      mkdirSync(folder, {recursive: true, mode: 0o700});
      const info = lstatSync(folder);
      if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022)))) {
        throw new Error('unsafe directory');
      }
    }
  } catch {
    throw new BackendError(`PROFILE_UNAVAILABLE: check ownership and permissions of ~/.agent-world-profiles/${provider} and its parent. Use real directories. Symlinks are unsafe here.`);
  }
  return dir;
}

// Use this environment for both login checks and turns. Other child processes keep their own settings.
export function profileEnvironment(provider: 'codex' | 'claude', source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dir = profileDir(provider, source);
  const env = {...source};
  delete env.CODEX_HOME;
  delete env.CODEX_SQLITE_HOME;
  delete env.CLAUDE_CONFIG_DIR;
  if (provider === 'codex') env.CODEX_HOME = dir;
  else env.CLAUDE_CONFIG_DIR = dir;
  return env;
}

export const codexLogin = 'CODEX_HOME="$HOME/.agent-world-profiles/codex" codex login';
const claudeLogin = 'CLAUDE_CONFIG_DIR="$HOME/.agent-world-profiles/claude" claude auth login';

// Older IDs stay in their original profile. Never retry an isolated ID in an interactive home.
// Each profile owns its adapter so Claude's login check cannot be reused across profiles.
export function subscriptionAdapter(provider: 'codex' | 'claude', workdir: string,
  create: (options: {workdir: string; env?: NodeJS.ProcessEnv}) => Adapter): Adapter {
  let original: Adapter | undefined, isolated: Adapter | undefined;
  return {
    async send(input) {
      if (input.sessionId && !input.profile) {
        original ??= create({workdir});
        return original.send(input);
      }
      isolated ??= create({workdir, env: profileEnvironment(provider, process.env)});
      try {
        return {...await isolated.send(input), profile: 'runner' as const};
      } catch (error) {
        if (error instanceof BackendError && ['CHATGPT_LOGIN_REQUIRED', 'CLAUDE_LOGIN_REQUIRED'].includes(error.message)) {
          throw new BackendError(`${error.message}: sign in to the runner profile with ${provider === 'codex' ? codexLogin : claudeLogin}`);
        }
        throw error;
      }
    },
  };
}
