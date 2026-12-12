// Subscription CLI profiles outlive worlds. Never follow a profile symlink into personal history.
import {lstatSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {BackendError} from './common.ts';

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
    throw new BackendError(`PROFILE_UNAVAILABLE: check ownership and permissions of ~/.agent-world-profiles/${provider} and its parent. Use real directories, not symlinks.`);
  }
  return dir;
}
