// Runner-owned local state under <world>/.llm-router/: run lock, agent sessions and in-flight turns.
// Facts only (session ids, seen message keys, saved instructions and answers); writes are atomic.
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';

export type SessionRecord = {provider: string; model: string; promptHash: string; sessionId: string; seen: string[]};
export type Sessions = {agents: Record<string, SessionRecord>};
export type Answer = {text: string; model: string};
export type Inflight = {turnId: string; savedAt: string; instruction: any; answer?: Answer};
export class LockError extends Error {}

export const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
// Ids restart after a router reset, so the key also covers sender and content.
export const seenKey = (m: {id: string; sender: string; content: unknown}) =>
  `${m.id}:${hash(`${m.sender}\0${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`)}`;

export function writeJsonAtomic(file: string, value: unknown) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2));
  renameSync(temp, file);
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function openState(world: string) {
  const dir = path.join(world, '.llm-router');
  const inflightDir = path.join(dir, 'inflight'), workdir = path.join(dir, 'workdir'), ollamaDir = path.join(dir, 'ollama');
  for (const folder of [inflightDir, workdir, ollamaDir]) mkdirSync(folder, {recursive: true});
  const sessionsFile = path.join(dir, 'sessions.json'), lockFile = path.join(dir, 'lock');
  const inflightFile = (turnId: string) => path.join(inflightDir, `${turnId.replace(/[^\w.-]/g, '_')}.json`);

  return {
    workdir, ollamaDir,
    acquireLock(): () => void {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          writeFileSync(lockFile, String(process.pid), {flag: 'wx'});
          return () => rmSync(lockFile, {force: true});
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const holder = Number(readFileSync(lockFile, 'utf8'));
          if (holder && alive(holder)) throw new LockError(`another llm-router run (pid ${holder}) is using this world`);
          rmSync(lockFile, {force: true});
        }
      }
      throw new LockError('could not take the run lock');
    },
    loadSessions(): Sessions {
      try { return JSON.parse(readFileSync(sessionsFile, 'utf8')); } catch { return {agents: {}}; }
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
