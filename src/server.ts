// agent-world-runner serve: an OpenAI-compatible chat-completions endpoint on 127.0.0.1 for chat UIs.
// Each world is a "model". Only the request's last user message is sent, because agents keep their
// own memory; requests to one world run one at a time. Host and content-type checks keep web pages
// out (DNS rebinding, cross-site posts). There is no API key: any local process can use the endpoint.
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {killAll} from './adapters/common.ts';
import {ConfigError, loadConfig} from './config.ts';
import {openWorld, type AdapterFactory} from './run-world.ts';
import type {Output} from './runner.ts';
import {openState, refuseOldState} from './state.ts';

export type ServeOptions = {worlds: string[]; port: number; adapters?: AdapterFactory};
const hosts = new Set(['127.0.0.1', 'localhost', '[::1]', 'host.docker.internal']);
const bodyLimit = 16 * 1024 * 1024;

class HttpError extends Error {
  status: number; type: string;
  constructor(status: number, type: string, message: string) { super(message); this.status = status; this.type = type; }
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  if (res.headersSent) { res.end(); return; }
  res.writeHead(status, {'content-type': 'application/json'});
  res.end(JSON.stringify(value));
}
const sendError = (res: http.ServerResponse, error: HttpError) =>
  sendJson(res, error.status, {error: {message: error.message, type: error.type, code: error.type}});

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0;
    req.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= bodyLimit) chunks.push(chunk); });
    req.on('end', () => size > bodyLimit ? reject(new HttpError(413, 'request_too_large', 'request body over 16 MB'))
      : resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// The last message must come from the user; array content keeps only its text parts.
function lastUserText(body: any): string {
  const last = Array.isArray(body?.messages) ? body.messages.at(-1) : undefined;
  if (last?.role !== 'user') throw new HttpError(400, 'invalid_request_error', 'the last message must be a user message');
  const text = typeof last.content === 'string' ? last.content
    : Array.isArray(last.content) ? last.content.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join('\n') : '';
  if (!text.trim()) throw new HttpError(400, 'invalid_request_error', 'the last user message has no text');
  return text;
}

export async function startServer(options: ServeOptions) {
  const worlds = new Map<string, {dir: string; queue: Promise<unknown>}>();
  for (const dir of options.worlds) {
    loadConfig(dir);
    refuseOldState(dir);
    const world = JSON.parse(readFileSync(path.join(dir, '.agent-world/world.json'), 'utf8'));
    const id = String(world.world?.id || path.basename(dir));
    if (worlds.has(id)) throw new ConfigError(`two worlds share the model id "${id}"`);
    worlds.set(id, {dir, queue: Promise.resolve()});
  }
  const active = new Set<{controller: AbortController; done: Promise<unknown>}>();
  const created = Math.floor(Date.now() / 1000);
  let port = options.port;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const host = /^(.+):(\d+)$/.exec(String(req.headers.host || '').toLowerCase());
    if (!host || !hosts.has(host[1]) || Number(host[2]) !== port) throw new HttpError(403, 'forbidden', 'requests must address the loopback host');
    const route = `${req.method} ${new URL(req.url || '/', 'http://x').pathname.replace(/\/+$/, '')}`;
    if (route === 'GET /v1/models') {
      sendJson(res, 200, {object: 'list', data: [...worlds.keys()].map(id => ({id, object: 'model', created, owned_by: 'agent-world-runner'}))});
      return;
    }
    if (route !== 'POST /v1/chat/completions') throw new HttpError(404, 'not_found', `no route ${route}`);
    if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'invalid_request_error', 'the body must be application/json');
    let body: any;
    try { body = JSON.parse(await readBody(req)); } catch (error) { throw error instanceof HttpError ? error : new HttpError(400, 'invalid_request_error', 'the body is not valid JSON'); }
    const model = String(body?.model ?? ''), world = worlds.get(model);
    if (!world) throw new HttpError(404, 'model_not_found', `no world named "${model}"`);
    const message = lastUserText(body), stream = body.stream === true;
    const holder = openState(world.dir).lockHolder();
    if (holder) throw new HttpError(409, 'world_locked', `world "${model}" is in use by another agent-world-runner run (pid ${holder})`);

    const controller = new AbortController(), id = `chatcmpl-${randomUUID()}`, now = Math.floor(Date.now() / 1000);
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    if (req.socket.destroyed) controller.abort(); // closed while the body was read
    const write = (data: string) => { if (!res.writableEnded && !res.destroyed) res.write(data); };
    const chunk = (delta: object, finish: string | null = null) =>
      write(`data: ${JSON.stringify({id, object: 'chat.completion.chunk', created: now, model, choices: [{index: 0, delta, finish_reason: finish}]})}\n\n`);
    let text = '', keepAlive: ReturnType<typeof setInterval> | undefined;
    const emit = (part: string) => { text += part; if (stream) chunk({content: part}); };
    if (stream) {
      res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive'});
      chunk({role: 'assistant', content: ''});
      keepAlive = setInterval(() => write(': keep-alive\n\n'), 15000);
    }
    const output: Output = {
      message: (agent, label, reply) => {
        // The router receives the original answer. Chat clients get the stop signal via finish_reason.
        const text = reply.trim().replace(/<world>\s*(?:stop|done|pass)\s*<\/world>$/i, '').trimEnd();
        if (text) emit(`\n\n**@${agent}** · ${label}\n\n${text}\n`);
      },
      notice: notice => emit(`\n\n> ${notice}\n`), debug: () => undefined, final: () => undefined,
    };
    const task = world.queue.then(async () => {
      if (controller.signal.aborted) return; // cancelled while queued: never touch the world
      let opened;
      try { opened = openWorld(world.dir, {adapters: options.adapters, resumeMatchingMessage: true}); }
      catch (error) { emit(`\n\n> error: ${(error as Error).message}\n`); return; }
      try { await opened.run(message, output, controller.signal); } finally { opened.release(); }
    });
    world.queue = task.catch(() => undefined);
    const entry = {controller, done: world.queue};
    active.add(entry);
    try { await task; } catch (error) { emit(`\n\n> error: ${(error as Error).message}\n`); }
    finally { active.delete(entry); clearInterval(keepAlive); }
    if (stream) { chunk({}, 'stop'); write('data: [DONE]\n\n'); res.end(); }
    else sendJson(res, 200, {id, object: 'chat.completion', created: now, model,
      choices: [{index: 0, message: {role: 'assistant', content: text.trim()}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 0, completion_tokens: 0, total_tokens: 0}});
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => sendError(res, error instanceof HttpError ? error : new HttpError(500, 'server_error', (error as Error).message)));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, '127.0.0.1', () => resolve()); });
  port = (server.address() as {port: number}).port;
  return {
    port, models: [...worlds.keys()],
    // Abort every run and kill its backends (they live in their own process groups), then wait for locks.
    async close() {
      for (const entry of active) entry.controller.abort();
      killAll();
      server.close(); server.closeAllConnections();
      await Promise.allSettled([...active].map(entry => entry.done));
    },
  };
}
