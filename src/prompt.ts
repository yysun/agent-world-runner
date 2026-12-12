// Builds the text sent to an agent's backend session for one router turn.
// A new session gets the whole scoped context. A continued session gets the context after its own
// last message: the router's context covers only the current run, so that is what the session has
// not seen (an agent with no message in the context gets all of it). The message that routed the
// turn is always included.

type Message = {id: string; sender: string; content: unknown};

const render = (m: Message) => `---\nfrom: ${m.sender}\nid: ${m.id}\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`;

export function turnText(instruction: any, options: {fresh: boolean; isOwn: (sender: string) => boolean}) {
  const context: Message[] = instruction.context || [];
  const routedFrom: Message | undefined = instruction.routedFrom;
  const lastOwn = options.fresh ? -1 : context.findLastIndex(m => options.isOwn(m.sender));
  const selected = context.slice(lastOwn + 1);
  if (routedFrom && !selected.some(m => m.id === routedFrom.id)) selected.push(routedFrom);
  const next = (instruction.workflow?.next || []).map((n: any) => `- ${n.node}: @${n.agent}`).join('\n') || '- none';
  const agent = instruction.agent;
  const guidance = instruction.workflow?.guidance ||
    'If you hand off, mention each target agent at the start of its own line and stop after the handoff.';
  return [
    `Workflow node: ${instruction.workflow?.node ?? '(none)'}`,
    `Workflow instruction: ${instruction.workflow?.instruction ?? '(none)'}`,
    `Allowed next workflow nodes:\n${next}`,
    `Routed-from message: ${routedFrom ? `${routedFrom.id} from ${routedFrom.sender}` : '(none)'}`,
    `${options.fresh ? 'Conversation so far' : 'New messages since your last turn'}:\n${selected.map(render).join('\n\n')}`,
    `Now produce ONLY @${agent}'s next message. ${guidance}`,
  ].join('\n\n');
}
