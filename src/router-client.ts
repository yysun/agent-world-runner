// Calls agent-world-skill's router as a subprocess through its documented file interface.
// The router's state file has no locking, so every call goes through one serial chain.
import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';

export class RouterError extends Error {}
type Paths = {requestPath?: string; resultPath?: string};

export function createRouterClient(world: string, router: string) {
  let chain: Promise<unknown> = Promise.resolve(), count = 0;

  function invoke(request: object, paths: Paths = {}): Promise<any> {
    const stamp = `${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}-${++count}`;
    const requestPath = paths.requestPath || `.agent-world/handoffs/requests/request-${stamp}-llm-router.json`;
    const resultPath = paths.resultPath || `.agent-world/handoffs/responses/result-${stamp}-llm-router.json`;
    for (const file of [requestPath, resultPath]) mkdirSync(path.dirname(path.resolve(world, file)), {recursive: true});
    writeFileSync(path.resolve(world, requestPath), JSON.stringify(request, null, 2));
    const env = {...process.env};
    delete env.AGENT_WORLD_CONFIG; delete env.AGENT_WORLD_STATE;
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [router, 'file', '--request', requestPath, '--result', resultPath], {cwd: world, env, maxBuffer: 16 * 1024 * 1024, detached: true}, (error, _stdout, stderr) => {
        if (error) {
          let reason = String(stderr || error.message).trim().split('\n')[0].slice(0, 300);
          try { reason = JSON.parse(String(stderr)).error || reason; } catch { /* plain text */ }
          reject(new RouterError(`router failed: ${reason}`));
          return;
        }
        try { resolve({result: JSON.parse(readFileSync(path.resolve(world, resultPath), 'utf8')), requestPath, resultPath}); }
        catch { reject(new RouterError('router wrote no readable result')); }
      });
    });
  }

  function call(request: object, paths?: Paths): Promise<any> {
    const next = chain.then(() => invoke(request, paths));
    chain = next.catch(() => undefined);
    return next.then(output => output.result);
  }

  return {
    user: (content: string) => call({command: 'user', content}),
    completeTurn: (turnId: string, content: string, contract?: Paths) => call({command: 'complete', turnId, content}, contract),
    completeAction: (actionId: string, content: object, contract?: Paths) => call({command: 'complete', actionId, content}, contract),
    reset: () => call({command: 'reset'}),
    // `state` is a compatibility output pinned by the tested router commit; its files are only clutter.
    async state(): Promise<any> {
      const next = chain.then(() => invoke({command: 'state'}));
      chain = next.catch(() => undefined);
      const {result, requestPath, resultPath} = await next;
      for (const file of [requestPath, resultPath]) rmSync(path.resolve(world, file), {force: true});
      return result;
    },
  };
}
export type RouterClient = ReturnType<typeof createRouterClient>;
