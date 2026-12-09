// Drives one llm-router command run: recover saved turns, send the user's message, follow router results.
// The router decides who speaks next; this loop only executes turns on each agent's backend session.
// Every returned instruction is saved under .llm-router/inflight/ until the router accepts its
// completion, so an interrupted run is finished by the next one instead of leaving the world stuck.
import {agentId, type Config} from './config.ts';
import {SessionLost, type Adapter} from './adapters/common.ts';
import {turnText} from './prompt.ts';
import type {RouterClient} from './router-client.ts';
import {hash, type Answer, type Inflight, type SessionRecord, type State} from './state.ts';

export type Output = {message(agent: string, label: string, text: string): void; notice(text: string): void; debug(text: string): void; final(text: string): void;
  working?(agent: string, label: string): void};
export type RunOptions = {config: Config; state: State; router: RouterClient; adapters: Record<string, Adapter>; output: Output;
  message?: string; signal?: AbortSignal; timeoutMs?: number};
const denial = {status: 'denied', summary: 'llm-router runs agents text-only and does not execute host actions'};
const seenLimit = 2000;

export async function run(options: RunOptions): Promise<number> {
  const {config, state, router, output} = options;
  const sessions = state.loadSessions();
  const agentQueues = new Map<string, Promise<unknown>>(), inProcess = new Set<string>();
  let fatal: Error | undefined, stopping = false, outcome: 'done' | 'blocked' | 'stuck' | undefined;
  // What the new message's phase reached (reset after recovery): decides the "no final answer" notice.
  let phase: {outcome?: string; last?: string} = {};
  const stop = (error: Error) => { fatal ??= error; stopping = true; };
  options.signal?.addEventListener('abort', () => stop(new Error('interrupted')), {once: true});
  if (options.signal?.aborted) stop(new Error('interrupted')); // a cancelled request never posts its message

  function serialPerAgent<T>(id: string, task: () => Promise<T>): Promise<T> {
    const next = (agentQueues.get(id) || Promise.resolve()).then(task);
    agentQueues.set(id, next.catch(() => undefined));
    return next;
  }

  async function handle(result: any): Promise<void> {
    switch (result?.type) {
      case 'agent_instruction': return dispatch([result]);
      case 'agent_instruction_batch': return dispatch(result.turns || []);
      case 'host_action': {
        if (stopping) { output.notice(`@${result.requestedBy} asked for host action "${result.kind}"; left pending (the run is stopping)`); return; }
        output.notice(`@${result.requestedBy} asked for host action "${result.kind}"; denied (agents run text-only)`);
        return handle(await router.completeAction(result.actionId, denial, result.responseContract));
      }
      case 'done': phase.outcome = 'done'; if (outcome !== 'stuck') outcome = 'done'; output.final(typeof result.final === 'string' ? result.final : JSON.stringify(result.final ?? '')); return;
      case 'blocked': phase.outcome = outcome = 'blocked'; output.notice(`blocked (${result.code}): ${result.reason}`); return;
      case 'idle': {
        const unknown = (result.awaitingTurns || []).filter((id: string) => !inProcess.has(id) && !state.hasInflight(id));
        if (unknown.length) { phase.outcome = outcome = 'stuck'; output.notice(`router is waiting for turns this runner does not have (${unknown.join(', ')}); run llm-router --reset`); }
        return;
      }
      default: throw new Error(`unexpected router result type "${result?.type}"`);
    }
  }

  async function dispatch(instructions: any[]) {
    const entries = instructions.map(instruction => ({turnId: instruction.turnId, savedAt: new Date().toISOString(), instruction}));
    for (const entry of entries) state.saveInflight(entry);
    if (stopping) return;
    await Promise.all(entries.map(entry => runTurn(entry)));
  }

  async function runTurn(entry: Inflight) {
    const {instruction, turnId} = entry;
    inProcess.add(turnId);
    try {
      if (instruction.ignoredMentions?.length) output.notice(`the workflow overrode your mention of ${instruction.ignoredMentions.map((a: string) => '@' + a).join(', ')}`);
      let answer = entry.answer;
      if (answer) output.notice(`completing the saved answer of @${instruction.agent} (${turnId})`);
      else {
        if (stopping) return;
        const id = agentId(config, instruction.agent);
        // A turn queued behind the same agent must not start once the run is stopping.
        const result = await serialPerAgent(id, () => stopping ? undefined : executeTurn(id, entry));
        if (!result) return;
        answer = result;
      }
      const next = await router.completeTurn(turnId, answer.text, instruction.responseContract);
      state.removeInflight(turnId);
      phase.last = instruction.agent;
      await handle(next);
    } catch (error) { stop(new Error(`turn ${turnId} of @${instruction.agent}: ${(error as Error).message}`)); }
    finally { inProcess.delete(turnId); }
  }

  async function executeTurn(id: string, entry: Inflight): Promise<Answer | undefined> {
    const {instruction} = entry, agent = config.agents[id], model = agent.model || '';
    output.working?.(id, model ? `${agent.provider}/${model}` : agent.provider);
    const promptHash = hash(String(instruction.systemPrompt ?? ''));
    let record: SessionRecord | undefined = sessions.agents[id];
    if (record && (record.provider !== agent.provider || record.model !== model)) { output.notice(`@${id} backend or model changed; starting a new session`); record = undefined; }
    if (record && record.promptHash !== promptHash) { output.notice(`@${id} system prompt changed; starting a new session`); record = undefined; }
    const isOwn = (sender: string) => config.names[String(sender).toLowerCase()] === id;
    const attempt = async (current?: SessionRecord) => {
      const {text, keys} = turnText(instruction, {fresh: !current, seen: new Set(current?.seen || []), isOwn});
      output.debug(`turn ${entry.turnId} @${id} session=${current?.sessionId || '(new)'}\n${text}`);
      const reply = await options.adapters[agent.provider].send({sessionId: current?.sessionId, systemPrompt: String(instruction.systemPrompt ?? ''),
        text, agent, timeoutMs: options.timeoutMs || 600000, signal: options.signal});
      const seen = [...new Set([...(current?.seen || []), ...keys])].slice(-seenLimit);
      return {reply, record: {provider: agent.provider, model, promptHash, sessionId: reply.sessionId, seen}};
    };
    let outcome;
    try { outcome = await attempt(record); }
    catch (error) {
      if (!(error instanceof SessionLost)) throw error;
      output.notice(`@${id} lost its earlier memory; starting a new session`);
      outcome = await attempt(undefined);
    }
    // Saved before the router call so a later router failure never loses the session or the answer.
    sessions.agents[id] = outcome.record;
    state.saveSessions(sessions);
    const answer = {text: outcome.reply.text, model: outcome.reply.model};
    state.saveInflight({...entry, answer});
    output.message(id, `${agent.provider}/${answer.model}`, answer.text);
    return answer;
  }

  async function recover() {
    const saved = state.listInflight();
    if (!saved.length) return;
    const routerState = await router.state();
    const pending = (routerState.pendingTurns || []).filter((t: any) => t.status === 'pending');
    const valid = saved.filter(entry => pending.some((t: any) => t.id === entry.turnId && t.runId === entry.instruction.runId
      && t.sourceMessageId === entry.instruction.routedFrom?.id && config.names[String(t.agent).toLowerCase()] === config.names[String(entry.instruction.agent).toLowerCase()]));
    for (const entry of saved.filter(entry => !valid.includes(entry))) {
      output.notice(`dropping saved turn ${entry.turnId} of @${entry.instruction.agent}: the router no longer has it pending`);
      state.removeInflight(entry.turnId);
    }
    if (valid.length) output.notice(`finishing ${valid.length} saved turn(s) from an earlier run first`);
    await Promise.all(valid.map(entry => runTurn(entry)));
  }

  let accepted = false;
  try {
    await recover();
    if (fatal) throw fatal;
    phase = {};
    if (options.message !== undefined) {
      const first = await router.user(options.message);
      accepted = true;
      await handle(first);
    }
    if (fatal) throw fatal;
  } catch (error) {
    const resend = options.message !== undefined && !accepted ? ' (your message was not sent; send it again after fixing this)' : '';
    output.notice(`error: ${(error as Error).message}${resend}`);
    return 1;
  }
  if (!phase.outcome && phase.last) {
    output.notice(`run ended without a final answer: the last reply, from @${phase.last}, started no further turn (or a join is waiting for a lane that never ran)`);
  }
  return outcome === 'blocked' ? 2 : outcome === 'stuck' ? 1 : 0;
}
