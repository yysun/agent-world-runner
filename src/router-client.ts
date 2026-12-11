// Calls this project's copy of the agent-world router in-process. route() is synchronous, so calls
// never interleave and the router's unlocked state file is safe within one process; the run lock
// keeps other processes out. Methods stay async so the runner and test wrappers keep one shape.
import path from 'node:path';
import {route} from './router/agent-world-router.cjs';

export class RouterError extends Error {}

export function createRouterClient(world: string) {
  const configPath = path.resolve(world, '.agent-world/world.json');
  const statePath = path.resolve(world, '.agent-world/agent-world-state.json');

  function call(request: {command: string; turnId?: string; actionId?: string; content?: unknown}): Promise<any> {
    try { return Promise.resolve(route({configPath, statePath, ...request})); }
    catch (error) { return Promise.reject(new RouterError(`router failed: ${(error as Error).message}`)); }
  }

  // The trailing contract argument is the router's file-handoff hint; in-process it has no use.
  return {
    user: (content: string) => call({command: 'user', content}),
    completeTurn: (turnId: string, content: string, _contract?: unknown) => call({command: 'complete', turnId, content}),
    completeAction: (actionId: string, content: object, _contract?: unknown) => call({command: 'complete', actionId, content}),
    reset: () => call({command: 'reset'}),
    state: () => call({command: 'state'}),
  };
}
export type RouterClient = ReturnType<typeof createRouterClient>;
