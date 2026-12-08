# llm-router

Runs an [agent-world-skill](../../agent-world-skill) world from the command line, or serves it to a
chat UI as an OpenAI-compatible endpoint, with each agent on
a Claude subscription (Claude Code CLI), a ChatGPT subscription (Codex CLI) or a local Ollama model.
agent-world-skill's router decides who speaks next (workflow graph, `@mention` rules, fan-in,
stop token, blocks); llm-router only executes the turns it returns and keeps each agent's memory in
that agent's backend session.

Tested against agent-world-skill commit `07a5415`, Claude Code 2.1.332, codex-cli 0.174.0, Node 22.23.

## Usage

Run from a folder that holds `.agent-world/world.json` (or pass `--world <dir>`):

```bash
node /path/to/llm-router/src/cli.ts "Should small teams adopt monorepos?"
```

```bash
node /path/to/llm-router/src/cli.ts --reset
```

- Agent messages print to stdout as `@<agent> (<provider>/<model>):`; the router's final content
  prints after `== done ==`. Notices and errors go to stderr.
- Exit codes: `0` done or settled idle, `2` blocked by the workflow, `1` any error.
- `LLM_ROUTER_DEBUG=1` prints each turn's text and session id to stderr.
- `LLM_ROUTER_TURN_TIMEOUT_MS` sets the per-turn timeout (default 10 minutes).
- Node ≥ 22.18 runs the TypeScript sources directly. Run from a clone (or `npm link`); Node does not
  strip types for files installed under `node_modules`.

## Serving an OpenAI-compatible endpoint

```bash
LLM_ROUTER_API_KEY=some-secret node /path/to/llm-router/src/cli.ts serve --world examples/debate --port 8787
```

- Listens on `127.0.0.1` only (default port 8787; `--world` can repeat). Each world is a model named
  by its `world.json` id; two worlds with the same id refuse to start.
- `GET /v1/models` and `POST /v1/chat/completions` (`stream: true` sends server-sent events ending in
  `data: [DONE]`). Each agent message arrives as `**@agent** · provider/model` followed by its text;
  notices, `blocked` and errors arrive as `> …` lines in the reply text with status 200.
- Only the last message, which must come from the user, is sent to the world (text parts of an array
  content are joined). Agents keep their own memory, so the UI's history, system prompt and
  parameters are ignored.
- Requests to one world run one at a time; a world held by a command-line run is refused with 409
  (if a command-line run takes it while a request waits, the reply says so in its text).
  Closing the request (the UI's stop button) aborts the run; its unfinished turn is finished at the
  start of the next reply.
- `LLM_ROUTER_API_KEY` set → every request needs `Authorization: Bearer <key>`. Without it any local
  process can use your subscriptions (a warning says so). Requests whose `Host` is not `127.0.0.1`,
  `localhost`, `[::1]` or `host.docker.internal` with the server's port, or whose body is not
  `application/json`, are refused, so web pages cannot reach the endpoint.
- Ctrl-C (or SIGTERM) stops runs and backends; unfinished turns resume on the next request. A second
  signal exits at once.
- `serve` is a subcommand only when nothing or an option follows it; `llm-router serve me a plan`
  is a message.

Connecting a UI (try a scratch copy of a world first, since every request enters agent memory):

- Base URL `http://127.0.0.1:8787/v1`; from a container on Docker Desktop (macOS, Windows)
  `http://host.docker.internal:8787/v1` (not Docker Engine on Linux). API key: the value of
  `LLM_ROUTER_API_KEY`, or any text when unset.
- Turn off side requests that would each run the workflow: title, tag and follow-up generation
  (Open WebUI: Admin → Settings → Interface; LibreChat: `titleConvo: false` on the endpoint).
- One conversation per world: the UI's separate chats all continue the same agent sessions, and
  regenerate sends a new turn rather than replacing the last one.
- A workflow can take minutes; raise the UI's client timeout if it gives up first (Open WebUI:
  `AIOHTTP_CLIENT_TIMEOUT`). Streaming replies send a keep-alive comment every 15 seconds.

## Configuration

`llm-router.json` next to `.agent-world/`:

```json
{
  "router": "../agent-world-skill/skills/agent-world/scripts/agent-world-router.js",
  "agents": {
    "pro": {"provider": "claude", "model": "sonnet"},
    "con": {"provider": "codex"},
    "judge": {"provider": "ollama", "model": "gemma4:e4b", "baseUrl": "http://localhost:11434/v1"}
  }
}
```

- `router` is resolved from the world folder; `AGENT_WORLD_ROUTER` is used when it is absent.
- Every agent in `world.json` needs an entry, checked before anything runs. Keys are agent ids;
  display names (`agents.<id>.name`) are mapped back to ids.
- `model` is optional for Claude and Codex (the CLI default) and required for Ollama.
- `world.json`'s `dispatch.model`, `dispatch.tools` and `subagentType` are ignored.

## Backends

- **Claude:** Claude Code in `--print` mode with customizations, hooks, MCP, slash commands and all
  tools off. Runs only when `claude auth status` reports a claude.ai subscription login; the agent's
  system prompt goes with every call (`--system-prompt-file`).
- **Codex:** one `codex app-server` process per turn with every tool feature off (shell, web, image,
  plugins, MCP, …), read-only sandbox, approvals never. Runs only with a ChatGPT account. The system
  prompt is sent when the thread starts.
- **Ollama:** `POST <baseUrl>/chat/completions`; llm-router keeps the chat history. Ollama truncates
  histories longer than the model's context size.
- CLIs get an allowlisted environment, so `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` never reach them.
- Agents are text-only. A `host_action` request is answered `denied` and the run continues; each
  denied retry is still a backend call, bounded only by the world's `turnLimit`.

## Sessions and memory

- An agent's first turn starts a session; later turns, runs and command invocations continue it.
- A continued session receives only the router's scoped context messages it has not received yet,
  never its own earlier messages, and always the message that routed the turn. A new session receives
  the whole scoped context.
- A changed provider, model or system prompt starts a new session (with a notice).
- If the backend no longer has the session (Claude "No conversation found…", Codex "no rollout found
  for thread id…", or a missing Ollama history file), llm-router starts a new one, sends the full
  scoped context and prints `@<agent> lost its earlier memory`. Other failures keep the session.
- The router's context is per run; with `contextScope: global`, messages beyond `contextLimit` that
  arrive between two turns of an agent are never delivered (router behaviour).
- Claude and Codex sessions persist in the CLIs' own stores, so they appear in Claude's `/resume`
  list and Codex's thread list (cwd `.llm-router/workdir`).

## Recovery and state

State lives in `<world>/.llm-router/` (safe to delete; deleting `sessions.json` forgets agent memory):

- `lock` — one run per world at a time; a second command run is refused (the server queues its own
  requests and refuses with 409 while a command run holds it).
- `sessions.json` — per agent: provider, model, prompt hash, session id, seen message keys.
- `inflight/` — every instruction the router returns, saved until the router accepts its
  completion, with the backend's answer once it exists.
- `workdir/` — empty backend working folder; `ollama/` — Ollama histories.

A failed or interrupted run leaves its unfinished turns in `inflight/`. The next run first drops
saved turns the router no longer has pending (notice), finishes the rest (a saved answer is
completed without calling the backend again), lets that earlier run settle, and only then sends the
new message. If the earlier run still has pending work, the router adds the new message to it. If
recovery fails, the new message is not sent; send it again. `--reset` clears the router's run state
and `inflight/` but keeps agent sessions. Recovery reads the router's `state` command, an
undocumented compatibility output pinned by the tested router commit.
