// Runner-owned local state under <world>/.agent-world-runner/: run lock, agent sessions and in-flight turns.
// Facts only (each agent's provider, profile and backend session id, saved instructions and answers); the
// backends keep the sessions' history and memory. Writes are atomic.
import {createHash} from 'node:crypto';
import {existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {ConfigError, afterMove} from './config.ts';

export type SessionRecord = {provider: string; sessionId: string; profile?: 'runner'};
export type Sessions = {agents: Record<string, SessionRecord>};
export type Answer = {text: string; model: string};
export type Inflight = {turnId: string; savedAt: string; instruction: any; answer?: Answer};
export class LockError extends Error {}

export function writeJsonAtomic(file: string, value: unknown) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2));
  renameSync(temp, file);
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

// A world whose state folder was left at llm-router's name is refused, so its sessions are not
// silently replaced by a new, empty state folder.
export function refuseOldState(world: string) {
  if (!existsSync(path.join(world, '.agent-world-runner')) && existsSync(path.join(world, '.llm-router'))) {
    throw new ConfigError(`this world's state folder is from llm-router; in ${world} run: mv .llm-router .agent-world-runner. ${afterMove}`);
  }
}

export function openState(world: string, chatId?: string) {
  refuseOldState(world);
  const root = path.join(world, '.agent-world-runner');
  // Chat IDs are client input. Keep the original paths for the CLI and shared HTTP state.
  const dir = chatId ? path.join(root, 'chats', createHash('sha256').update(chatId).digest('hex')) : root;
  const routerStatePath = chatId ? path.resolve(dir, 'agent-world-state.json') : undefined;
  const inflightDir = path.join(dir, 'inflight'), workdir = path.join(dir, 'workdir');
  for (const folder of [inflightDir, workdir]) mkdirSync(folder, {recursive: true});
  const sessionsFile = path.join(dir, 'sessions.json'), lockFile = path.join(dir, 'lock');
  const inflightFile = (turnId: string) => path.join(inflightDir, `${turnId.replace(/[^\w.-]/g, '_')}.json`);

  return {
    dir,
    routerStatePath,
    workdir,
    acquireLock(): () => void {
      // Hard-link a file that already holds the pid, so the lock never exists empty.
      const temp = `${lockFile}.${process.pid}.tmp`;
      writeFileSync(temp, String(process.pid));
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            linkSync(temp, lockFile);
            return () => rmSync(lockFile, {force: true});
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            const holder = Number(readFileSync(lockFile, 'utf8'));
            if (holder && alive(holder)) throw new LockError(`another agent-world-runner run (pid ${holder}) is using this world`);
            rmSync(lockFile, {force: true});
          }
        }
      } finally { rmSync(temp, {force: true}); }
      throw new LockError('could not take the run lock');
    },
    // A live run lock held by another process (a command-line run or another server), if any.
    lockHolder(): number | undefined {
      try { const pid = Number(readFileSync(lockFile, 'utf8')); return pid && pid !== process.pid && alive(pid) ? pid : undefined; }
      catch { return undefined; }
    },
    // An absent profile keeps pre-isolation sessions in their original CLI home.
    loadSessions(): Sessions {
      let raw: any;
      try { raw = JSON.parse(readFileSync(sessionsFile, 'utf8')); } catch { return {agents: {}}; }
      const agents: Record<string, SessionRecord> = {};
      for (const [id, record] of Object.entries<any>(raw?.agents || {})) {
        if (typeof record?.sessionId === 'string' && record.sessionId && typeof record.provider === 'string') {
          agents[id] = {provider: record.provider, sessionId: record.sessionId};
          if (record.profile === 'runner') agents[id].profile = 'runner';
        }
      }
      return {agents};
    },
    saveSessions: (sessions: Sessions) => writeJsonAtomic(sessionsFile, sessions),
    listInflight(): Inflight[] {
      return readdirSync(inflightDir).filter(name => name.endsWith('.json'))
        .map(name => JSON.parse(readFileSync(path.join(inflightDir, name), 'utf8')) as Inflight)
        .sort((a, b) => a.savedAt.localeCompare(b.savedAt));
    },
    hasInflight: (turnId: string) => { try { readFileSync(inflightFile(turnId)); return true; } catch { return false; } },
    saveInflight: (entry: Inflight) => writeJsonAtomic(inflightFile(entry.turnId), entry),
    removeInflight: (turnId: string) => rmSync(inflightFile(turnId), {force: true}),
    clearInflight() { for (const name of readdirSync(inflightDir)) rmSync(path.join(inflightDir, name), {force: true}); },
  };
}
export type State = ReturnType<typeof openState>;
