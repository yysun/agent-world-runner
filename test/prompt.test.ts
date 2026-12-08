import assert from 'node:assert/strict';
import {test} from 'node:test';
import {turnText} from '../src/prompt.ts';
import {seenKey} from '../src/state.ts';

const human1 = {id: 'message_0001', sender: 'human', content: 'first question'};
const own = {id: 'message_0002', sender: 'pro', content: 'my earlier answer'};
const human2 = {id: 'message_0004', sender: 'human', content: 'second question'};
const instruction = {
  agent: 'pro', workflow: {node: 'pro', instruction: 'Argue.', next: [{node: 'con', agent: 'con'}]},
  routedFrom: human2, context: [human1, own, human2],
};
const isOwn = (sender: string) => sender === 'pro';

test('a new session gets the whole scoped context, own messages included', () => {
  const {text} = turnText(instruction, {fresh: true, seen: new Set(), isOwn});
  for (const part of ['first question', 'my earlier answer', 'second question', 'Conversation so far', '- con: @con']) assert.ok(text.includes(part), part);
});

test('a continued session gets only unseen messages from others', () => {
  const {text} = turnText(instruction, {fresh: false, seen: new Set([seenKey(human1)]), isOwn});
  assert.ok(text.includes('second question'));
  assert.ok(!text.includes('first question'));
  assert.ok(!text.includes('my earlier answer'));
  assert.ok(text.includes('New messages since your last turn'));
});

test('the routed-from message is always sent, even when already seen', () => {
  const seen = new Set([human1, own, human2].map(seenKey));
  const {text, keys} = turnText(instruction, {fresh: false, seen, isOwn});
  assert.ok(text.includes('second question'));
  assert.equal(keys.length, 4);
});

test('seen keys differ when a reset reuses an id for different content', () => {
  assert.notEqual(seenKey(human1), seenKey({...human1, content: 'another question'}));
});
