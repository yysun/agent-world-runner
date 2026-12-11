// agent-cli backend: the user's own agent CLI, billed to an API key, in chats it keeps and resumes by id.
// Each agent gets its own workspace (<world>/.agent-world-runner/agent-cli/<id>/) so agent-cli never touches the
// world's .agent-world/. Read-only tool permission blocks writes and shell commands; web_fetch stays on
// (the user accepted that). Only the selected LLM provider's variables are passed, and global skills are pinned
// off so a workspace .env cannot turn them on.
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {agentCliKeys, splitAgentCliModel} from '../config.ts';
import {BackendError, SessionLost, cliEnvironment, startCli, type Adapter} from './common.ts';

// The turn text is one argument; Linux limits a single argument to 128 KiB.
const maxTextBytes = 100000;

export function createAgentCliAdapter(options: {dir: string; env?: NodeJS.ProcessEnv}): Adapter {
  const source = options.env || process.env, bin = source.AGENT_CLI_BIN || 'agent-cli';
  return {
    async send(input) {
      const llm = splitAgentCliModel(input.agent.model), names = agentCliKeys[llm.provider];
      const missing = names.find(name => !source[name]);
      if (missing) throw new BackendError(`AGENT_CLI_KEY_MISSING: ${missing}`);
      const keys: Record<string, string> = Object.fromEntries(names.map(name => [name, source[name]!]));
      if (llm.provider === 'azure') {
        keys.AZURE_OPENAI_DEPLOYMENT_NAME = llm.model;
        if (source.AZURE_OPENAI_API_VERSION) keys.AZURE_OPENAI_API_VERSION = source.AZURE_OPENAI_API_VERSION;
      }
      if (llm.provider === 'ollama') keys.OLLAMA_BASE_URL = source.OLLAMA_BASE_URL || 'http://localhost:11434/v1';
      if (Buffer.byteLength(input.text) > maxTextBytes) throw new BackendError('TURN_TOO_LARGE');
      // A NUL byte cannot be passed in an argument (spawn would throw with the text in its message).
      if (input.text.includes('\0')) throw new BackendError('INVALID_TURN_TEXT');
      const workspace = path.resolve(options.dir, input.id);
      mkdirSync(workspace, {recursive: true});
      // agent-cli reads AGENTS.md on every turn, so an edited prompt applies at once.
      writeFileSync(path.join(workspace, 'AGENTS.md'), input.systemPrompt, {mode: 0o600});
      const args = ['--workspace', workspace, '--stream-off', '--tool-permission', 'read', '--web-search', 'false',
        ...(input.agent.model ? ['--provider', llm.provider] : []), ...(llm.model ? ['--model', llm.model] : []),
        // gpt-6-luna on Azure rejects function tools with any reasoning_effort on chat completions (probe);
        // only that deployment is verified.
        ...(llm.provider === 'azure' ? ['--reasoning-effort', 'none'] : []),
        ...(input.sessionId ? ['--chat-id', input.sessionId] : ['--new-chat']), '--', input.text];
      const env = cliEnvironment(source, {...keys, AGENT_CLI_GLOBAL_SKILLS: 'false'});
      let failure: Error | undefined, stdout = '', stderr = '';
      const {child, closed} = startCli(bin, args, {cwd: workspace, env, timeoutMs: input.timeoutMs, signal: input.signal, onFail: error => { failure ??= error; }});
      child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      // stderr is only matched for the chat id and the missing-chat error, never shown.
      child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
      child.stdin!.end();
      const code = await closed;
      if (failure) throw failure;
      if (code !== 0) {
        if (input.sessionId && /^Missing chat session file: /m.test(stderr)) throw new SessionLost();
        // A failed --new-chat has already printed its chat_id; it is not saved.
        throw new BackendError('GENERATION_FAILED');
      }
      const sessionId = input.sessionId || /^chat_id=(\S+)$/m.exec(stderr)?.[1];
      if (!sessionId) throw new BackendError('INVALID_PROTOCOL');
      const text = stdout.trim();
      if (!text) throw new BackendError('EMPTY_OUTPUT');
      return {sessionId, text, model: input.agent.model || 'openai'};
    },
  };
}
