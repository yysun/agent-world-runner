// Builds the text sent to an agent's backend session for one router turn.
// A new session gets the whole scoped context; a continued session only what it has not received,
// never its own earlier messages, and always the message that routed the turn.
import {seenKey} from './state.ts';

type Message = {id: string; sender: string; content: unknown};

const render = (m: Message) => `---\nfrom: ${m.sender}\nid: ${m.id}\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`;

export function turnText(instruction: any, options: {fresh: boolean; seen: Set<string>; isOwn: (sender: string) => boolean}) {
  const context: Message[] = instruction.context || [];
  const routedFrom: Message | undefined = instruction.routedFrom;
  const selected = options.fresh ? [...context]
    : context.filter(m => !options.isOwn(m.sender) && !options.seen.has(seenKey(m)));
  if (routedFrom && !selected.some(m => m.id === routedFrom.id)) selected.push(routedFrom);
  const next = (instruction.workflow?.next || []).map((n: any) => `- ${n.node}: @${n.agent}`).join('\n') || '- none';
  const agent = instruction.agent;
  const text = [
    `Workflow node: ${instruction.workflow?.node ?? '(none)'}`,
    `Workflow instruction: ${instruction.workflow?.instruction ?? '(none)'}`,
    `Allowed next workflow nodes:\n${next}`,
    `Routed-from message: ${routedFrom ? `${routedFrom.id} from ${routedFrom.sender}` : '(none)'}`,
    `${options.fresh ? 'Conversation so far' : 'New messages since your last turn'}:\n${selected.map(render).join('\n\n')}`,
    `Now produce ONLY @${agent}'s next message. If you hand off, mention the target agent at the start of its own paragraph and stop after that handoff.`,
  ].join('\n\n');
  const keys = [...context, ...(routedFrom ? [routedFrom] : [])].map(seenKey);
  return {text, keys};
}
