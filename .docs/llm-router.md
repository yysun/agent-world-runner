# llm-router

Runs an [agent-world-skill](../../agent-world-skill) world from the command line, or serves it to a
chat UI as an OpenAI-compatible endpoint, with each agent on
a Claude subscription (Claude Code CLI) or a ChatGPT subscription (Codex CLI).
agent-world-skill's router decides who speaks next (workflow graph, `@mention` rules, fan-in,
stop token, blocks); llm-router only executes the turns it returns. Each agent's history and memory
live in its backend session; llm-router stores only which session that is.

Tested against agent-world-skill commit `07a5415`, Claude Code 2.1.332, codex-cli 0.174.0, Node 22.23.

## Usage

Run from a folder that holds `.agent-world/world.json` (or pass `--world <dir>`; options may come
before or after the command word):

```bash
node /path/to/llm-router/src/cli.ts "Should small teams adopt monorepos?"
```

```bash
node /path/to/llm-router/src/cli.ts --reset
```

- Agent messages print to stdout as `@<agent> (<provider>/<model>):`; the router's final content
  prints after `== done ==`. Notices and errors go to stderr, along with one
  `… @<agent> (<provider>/<model>) is working` line as each backend turn starts.
- If a run settles without a final answer (the last reply mentioned no one, or a join is waiting
  for a lane that never ran), a notice says `run ended without a final answer` and names the agent
  of the last reply. Only the new message's own run counts: an earlier run finished during
  recovery does not hide it. The exit code stays `0`, and `serve` puts the same notice in its reply.
  There is no hand-off timer; each turn has the per-turn timeout below.
- The command word is the first argument that is not an option or an option's value (`--world`,
  `--port` and `--dir` take values): `serve`, `chat`, `init` or `help` selects that command.
  Anything else is a message. A one-word message close to a command (one letter away, or two when
  both the word and the command have five letters or more, from `serve`, `chat`, `init` or `reset`; for example `server`,
  `chats`, `int`, `reset`), alone or followed only by options or a pattern id, is refused with a
  "did you mean" hint and never sent. Longer unquoted messages run (`llm-router what is a
  monorepo`); a message starting with a command word must be quoted (`llm-router "serve me a
  plan"`). An option the command does not take (`chat --port 1`) prints usage and exits 1.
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

## Chat

```bash
node /path/to/llm-router/src/cli.ts chat --world examples/debate
```

Each line typed is one message, run exactly like `llm-router "<message>"`, so agents continue
their sessions across lines. The world's lock is held only while a message runs; `serve` or a
command run can use the world between messages. A bad world fails at startup (exit 1); a blocked
run, a backend error or a locked world prints the reason and the chat continues.

- `/reset` clears the router's run state and saved turns (sessions kept), `/help`, `/exit` or
  Ctrl-D. Other `/…` lines are refused, not sent.
- Ctrl-C stops the running message and kills its backend CLIs; unfinished turns resume with the
  next message. A second Ctrl-C while it is still stopping exits at once (130). Ctrl-C at an empty
  prompt ends the chat; on a partly typed line it clears the line.
- Piped input works (no prompt is shown): `printf 'First\nSecond\n' | llm-router chat`.

## Creating a world

```bash
node /path/to/llm-router/src/cli.ts init direct-handoff --dir my-world
```

`init` with no pattern lists the ten patterns: broadcast, direct-handoff, multi-agent-fan-out,
fan-in-collector, sequential-pipeline, intent-router, fsm-state-token, debate-ping-pong-loop,
orchestrator-worker and free-mention. It writes `.agent-world/world.json` (world id from the folder
name), each agent's prompt, `world.eval.md` (routing cases for agent-world-skill's eval script) and
`llm-router.json` with every agent on `claude`; edit the file to use other backends. The router path
is `AGENT_WORLD_ROUTER` when set, else a sibling `agent-world-skill` checkout when one exists.
It refuses (exit 1, nothing written) when `.agent-world/` or `llm-router.json` already exists.

- Generated prompts tell each agent its role, task and handoff, to start each handoff on its own
  line with the `@mention`, that it has no tools, and either the stop token (agents that finish the
  run) or not to use it.
- broadcast, multi-agent-fan-out, fan-in-collector and orchestrator-worker set `parallelDispatch`:
  their lanes run at once and the join runs after the last one.
- fan-in-collector: a plain message runs researcher, then analyst, then collector, one after
  another. Mentioning `@researcher` and `@analyst` on separate lines runs both lanes at once; if
  the analyst finishes first, it runs once more after the researcher's handoff, an extra turn,
  before the collector.
- Custom graphs and per-agent backend choice are not part of `init`; edit the generated files
  (agent-world-skill's Studio edits worlds too).

## Configuration

`llm-router.json` next to `.agent-world/`:

```json
{
  "router": "../agent-world-skill/skills/agent-world/scripts/agent-world-router.js",
  "agents": {
    "pro": {"provider": "claude", "model": "sonnet"},
    "con": {"provider": "codex"},
    "judge": {"provider": "claude"}
  }
}
```

- `router` is resolved from the world folder; `AGENT_WORLD_ROUTER` is used when it is absent.
- Every agent in `world.json` needs an entry, checked before anything runs. Keys are agent ids;
  display names (`agents.<id>.name`) are mapped back to ids.
- `provider` is `claude` or `codex`. `ollama` is refused (no longer supported).
- `model` is optional (the CLI default).
- `world.json`'s `dispatch.model`, `dispatch.tools` and `subagentType` are ignored.

## Backends

- **Claude:** Claude Code in `--print` mode with customizations, hooks, MCP, slash commands and all
  tools off. Runs only when `claude auth status` reports a claude.ai subscription login. The agent's
  system prompt goes with every call (`--system-prompt-file`), but a resumed session keeps the prompt
  it started with.
- **Codex:** one `codex app-server` process per turn with every tool feature off (shell, web, image,
  plugins, MCP, …), read-only sandbox, approvals never. Runs only with a ChatGPT account. The system
  prompt is sent only when the thread starts (Codex keeps it); the model is sent on every turn.
- CLIs get an allowlisted environment, so `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` never reach them.
- Agents are text-only. A `host_action` request is answered `denied` and the run continues; each
  denied retry is still a backend call, bounded only by the world's `turnLimit`.

## Sessions and memory

- An agent's first turn starts a session; later turns, runs and command invocations continue it.
- The backends keep each session's history and memory. llm-router stores only the provider and
  session id per agent, and resuming a session keeps the backend's prompt cache warm.
- A continued session receives the router's scoped context messages after the agent's own last
  message, or the whole scoped context when the agent has no message in it (its first turn of a
  run, since the router's context covers one run). It always receives the message that routed the
  turn, and never its own earlier messages. A new session receives the whole scoped context. Each
  turn's text ends by asking the agent to mention each target agent at the start of its own line,
  which parallel handoffs need.
  - In a parallel world, a message another lane posts while an agent is writing its reply is not
    sent to that agent's next turn in the same run, unless it is the message that routed that turn. The same goes, in `agent` scope, for a required
    node's message older than the agent's own last message, when one agent owns several nodes.
    The generated patterns avoid both; custom graphs may not.
- A changed model applies on the next turn in the same session. Removing `model` from a Codex
  agent sends no model on resume, so the thread most likely keeps its previous one.
- A session keeps the system prompt it started with, on both Claude Code and Codex; an edited
  prompt does not restart it. To apply an edited prompt, remove that agent's entry from
  `.llm-router/sessions.json` between runs (a running run rewrites the file). The agent then starts
  a new session with the new prompt, without its earlier memory.
- A changed provider starts a new session, with the notice `@<agent> backend changed`.
- If the backend no longer has the session (Claude "No conversation found…", Codex "no rollout found
  for thread id…"), llm-router starts a new one, sends the full
  scoped context and prints `@<agent> lost its earlier memory`. Other failures keep the session.
- The router's context is per run; with `contextScope: global`, messages beyond `contextLimit` that
  arrive between two turns of an agent are never delivered (router behaviour).
- Claude and Codex sessions persist in the CLIs' own stores, so they appear in Claude's `/resume`
  list and Codex's thread list (cwd `.llm-router/workdir`).

## Recovery and state

State lives in `<world>/.llm-router/` (safe to delete; deleting `sessions.json` forgets agent memory):

- `lock` — one run per world at a time; a second command run is refused (the server queues its own
  requests and refuses with 409 while a command run holds it).
- `sessions.json` — per agent: provider and session id. Files from earlier versions are read as
  well; their extra fields are dropped on the next write.
- `inflight/` — every instruction the router returns, saved until the router accepts its
  completion, with the backend's answer once it exists.
- `workdir/` — empty backend working folder. (An `ollama/` folder from an earlier version is
  unused.)

A failed or interrupted run leaves its unfinished turns in `inflight/`. The next run first drops
saved turns the router no longer has pending (notice), finishes the rest (a saved answer is
completed without calling the backend again), lets that earlier run settle, and only then sends the
new message. If the earlier run still has pending work, the router adds the new message to it. If
recovery fails, the new message is not sent; send it again. `--reset` clears the router's run state
and `inflight/` but keeps agent sessions. Recovery reads the router's `state` command, an
undocumented compatibility output pinned by the tested router commit.
