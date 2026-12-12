// Exercise the profile filesystem boundary without using real CLI homes or credentials.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {profileDir} from '../src/adapters/profiles.ts';

function scratch(t: TestContext) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'runner profiles '));
  t.after(() => rmSync(HOME, {recursive: true, force: true}));
  return {HOME};
}

test('subscription profiles are private, lazy and stable when HOME is also a world', t => {
  const env = scratch(t), root = path.join(env.HOME, '.agent-world-profiles');
  const codex = profileDir('codex', env);
  assert.equal(codex, path.join(root, 'codex'));
  assert.equal(existsSync(path.join(root, 'claude')), false);
  assert.equal(profileDir('claude', env), path.join(root, 'claude'));
  for (const dir of [root, codex, path.join(root, 'claude')]) assert.equal(statSync(dir).mode & 0o077, 0);
  writeFileSync(path.join(codex, 'history'), 'keep');
  assert.deepEqual(readdirSync(profileDir('codex', env)), ['history']);
});

test('invalid homes and profile links fail without writing through the link', t => {
  assert.throws(() => profileDir('codex', {HOME: '.'}), /PROFILE_UNAVAILABLE/);
  for (const nested of [false, true]) {
    const env = scratch(t), personal = scratch(t).HOME, root = path.join(env.HOME, '.agent-world-profiles');
    if (nested) mkdirSync(root, {mode: 0o700});
    symlinkSync(personal, nested ? path.join(root, 'claude') : root);
    assert.throws(() => profileDir('claude', env), /PROFILE_UNAVAILABLE/);
    assert.deepEqual(readdirSync(personal), []);
  }
});
