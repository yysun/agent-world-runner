import assert from 'node:assert/strict';
import {test} from 'node:test';
import {turnText} from '../src/prompt.ts';

const human1 = {id: 'message_0001', sender: 'human', content: 'first question'};
const own = {id: 'message_0002', sender: 'pro', content: 'my earlier answer'};
const human2 = {id: 'message_0004', sender: 'human', content: 'second question'};
const instruction = {
  agent: 'pro', workflow: {node: 'pro', instruction: 'Argue.', next: [{node: 'con', agent: 'con'}]},
  routedFrom: human2, context: [human1, own, human2],
};
const isOwn = (sender: string) => sender === 'pro';

test('a new session gets the whole scoped context, own messages included', () => {
  const text = turnText(instruction, {fresh: true, isOwn});
  for (const part of ['first question', 'my earlier answer', 'second question', 'Conversation so far', '- con: @con']) assert.ok(text.includes(part), part);
});

test('a continued session gets the messages after its own last one, with the workflow step', () => {
  const text = turnText(instruction, {fresh: false, isOwn});
  assert.ok(text.includes('second question'));
  assert.ok(!text.includes('first question'));
  assert.ok(!text.includes('my earlier answer'));
  for (const part of ['New messages since your last turn', 'Workflow node: pro', '- con: @con']) assert.ok(text.includes(part), part);
});

test('a continued session with no own message in the context gets the whole context', () => {
  const text = turnText({...instruction, context: [human1, human2]}, {fresh: false, isOwn});
  assert.ok(text.includes('first question') && text.includes('second question'));
});

test('the routed-from message is always sent, even when it comes before the own last message', () => {
  const text = turnText({...instruction, routedFrom: human1}, {fresh: false, isOwn});
  assert.ok(text.includes('first question') && text.includes('second question'));
  assert.ok(!text.includes('my earlier answer'));
});
