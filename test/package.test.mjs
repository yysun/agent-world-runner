import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import pkg from '../package.json' with {type: 'json'};

test('a clean npm install runs the packed CLI without a checkout or backend', t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'agent-world-install-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const archive = process.env.TARBALL || path.join(cwd,
    execFileSync('npm', ['pack', '--silent', '--pack-destination', cwd], {encoding: 'utf8'}).trim());
  execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', archive], {cwd});
  const bin = path.join(cwd, 'node_modules/.bin/agent-world');
  const run = (...args) => {
    const result = spawnSync(bin, args, {cwd, encoding: 'utf8', input: '/help\n/exit\n', timeout: 5000});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout + result.stderr;
  };
  assert.equal(run('--version').trim(), pkg.version);
  assert.match(run(), /agent-world init/);
  assert.match(run('init', 'direct-handoff', '--dir', 'my world'), /agent-world chat --world "my world"/);
  const config = JSON.parse(readFileSync(path.join(cwd, 'my world/agent-world-runner.json'), 'utf8'));
  assert.equal(config.agents.sender.provider, 'codex');
  assert.match(run('chat', '--world', 'my world'), /\/reset/);
  run('--world', 'my world', '--reset');
});
