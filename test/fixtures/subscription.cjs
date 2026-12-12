#!/usr/bin/env node
// Offline CLI double. Keep sessions under the profile received by the child process.
// A login marker simulates a subscription, including in the planted interactive homes.
const fs = require('node:fs'), path = require('node:path'), {randomUUID} = require('node:crypto');
const args = process.argv.slice(2), codex = args[0] === 'app-server';
const {CODEX_HOME, CODEX_SQLITE_HOME, CLAUDE_CONFIG_DIR, HOME, OPENAI_API_KEY, ANTHROPIC_API_KEY} = process.env;
const home = codex ? CODEX_HOME : CLAUDE_CONFIG_DIR;
const out = message => console.log(JSON.stringify(message));
const record = (action, id) => fs.appendFileSync(path.join(HOME, 'events'), JSON.stringify({
  action, id, home, sqlite: CODEX_SQLITE_HOME, other: codex ? CLAUDE_CONFIG_DIR : CODEX_HOME,
  key: Boolean(OPENAI_API_KEY || ANTHROPIC_API_KEY),
}) + '\n');
const loggedIn = fs.existsSync(path.join(home, 'login'));
function session(id, resume) {
  record(resume ? 'resume' : 'start', id);
  const file = path.join(home, id);
  if (resume && !fs.existsSync(file)) return false;
  fs.appendFileSync(file, 'turn\n');
  return true;
}
if (codex) {
  const features = Object.fromEntries(args.flatMap((v, i) => v === '--disable' ? [[args[i+1], false]] : []));
  require('node:readline').createInterface({input: process.stdin}).on('line', line => {
    const {id, method, params} = JSON.parse(line);
    const ok = result => out({id, result});
    if (id === undefined) return;
    if (method === 'initialize') ok({});
    else if (method === 'account/read') {
      record('auth');
      ok({account: loggedIn ? {type: 'chatgpt'} : null});
    } else if (method === 'config/read') ok({config: {features}});
    else if (method === 'thread/start' || method === 'thread/resume') {
      if (method === 'thread/start' && params.ephemeral !== false) process.exit(1);
      const thread = {id: params.threadId || randomUUID()};
      if (!session(thread.id, method === 'thread/resume')) return out({id, error: {message: 'no rollout found for thread id ' + thread.id}});
      ok({thread, model: 'offline', modelProvider: 'openai'});
    } else if (method === 'mcpServerStatus/list') ok({data: []});
    else if (method === 'turn/start') {
      ok({});
      const {threadId} = params;
      out({method: 'item/completed', params: {threadId, item: {type: 'agentMessage', text: 'Brief.'}}});
      out({method: 'turn/completed', params: {threadId, turn: {status: 'completed'}}});
    } else process.exit(1);
  });
} else if (args.includes('auth')) {
  record('auth');
  out({loggedIn, authMethod: 'claude.ai', apiProvider: 'firstParty'});
  if (!loggedIn) process.exitCode = 1;
} else {
  const resume = args.includes('--resume'), id = args[args.indexOf(resume ? '--resume' : '--session-id') + 1];
  if (!session(id, resume)) {
    out({type: 'result', errors: ['No conversation found with session ID: ' + id]});
    process.exitCode = 1;
  } else {
    out({type: 'system', subtype: 'init', tools: [], mcp_servers: []});
    out({type: 'result', subtype: 'success', result: 'Verdict.'});
  }
}
