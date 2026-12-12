# agent-world-runner

Renamed from llm-router on 2026-12-11 (see [Moving a world from llm-router](#moving-a-world-from-llm-router)).

Runs an agent-world world from the command line, or serves it to a chat UI as an OpenAI-compatible
endpoint, with each agent on a Claude subscription (Claude Code CLI), a ChatGPT subscription (Codex
CLI) or the user's own agent-cli (billed to an API key). Install the CLI with `npm install -g agent-world` on Node.js 22.18 or newer.
The `agent-world-runner` alias, config files, state and environment variables keep their names.

The router decides who speaks next (workflow graph, `@mention` rules, fan-in, stop token, blocks);
the runner only executes the turns it returns. The router is `src/router/agent-world-router.cjs`, a
copy of agent-world-skill's router at commit `0bcbe89` that this project now owns, and the runner
calls it in-process (no subprocess, no handoff files). Each agent's history and memory live in its
backend session; the runner stores only which session that is.

Tested with Claude Code 2.1.332, codex-cli 0.174.0, agent-cli 0.1.0 (live with azure/gpt-6-luna
and ollama/gemma4:e4b), Node 22.23.

## Usage

Run `agent-world` for help and `agent-world --version` for the installed version.
Run from a folder that holds `.agent-world/world.json` (or pass `--world <dir>`; options may come
before or after the command word):

```bash
agent-world "Should small teams adopt monorepos?"
```

```bash
agent-world --reset
```

- Agent messages print to stdout as `@<agent> (<provider>/<model>):`; the router's final content
  prints after `== done ==`. Notices and errors go to stderr, along with one
  `… @<agent> (<provider>/<model>) is working` line as each backend turn starts.
- [Routing](#routing) controls when a run finishes. In older worlds without `workflow.routing`,
  a stop token finishes a run unless a routing error is pending. A single explicitly declared
  terminal node can also finish when no other work is pending.
- If a run settles without a final answer (a reply that is not from a last step mentioned no one,
  several last steps replied, or a join is waiting for a lane that never ran), a notice says `run ended without a final answer` and names the agent
  of the last reply. Only the new message's own run counts: an earlier run finished during
  recovery does not hide it. The exit code stays `0`, and `serve` puts the same notice in its reply.
  There is no hand-off timer; each turn has the per-turn timeout below.
- The command word is the first argument that is not an option or an option's value (`--world`,
  `--port` and `--dir` take values): `serve`, `chat`, `init` or `help` selects that command.
  Anything else is a message. A one-word message close to a command (one letter away, or two when
  both the word and the command have five letters or more, from `serve`, `chat`, `init` or `reset`; for example `server`,
  `chats`, `int`, `reset`), alone or followed only by options or a pattern id, is refused with a
  "did you mean" hint and never sent. Longer unquoted messages run (`agent-world what is a
  monorepo`); a message starting with a command word must be quoted (`agent-world "serve me a
  plan"`). An option the command does not take (`chat --port 1`) prints usage and exits 1.
- Exit codes: `0` done or settled idle, `2` blocked by the workflow, `1` any error.
- `AGENT_WORLD_RUNNER_DEBUG=1` prints each turn's text and session id to stderr.
- `AGENT_WORLD_RUNNER_TURN_TIMEOUT_MS` sets the per-turn timeout (default 10 minutes).
- The npm package ships compiled JavaScript. In a checkout, use `node src/cli.ts` in place of
  `agent-world` or run `npm ci && npm run build` before `npm link`.

## Serving an OpenAI-compatible endpoint

```bash
agent-world serve --world my-world --port 8787
```

- Listens on `127.0.0.1` only (default port 8787; `--world` can repeat). The server refuses to start
  if two worlds share an ID.
- `GET /v1/models` lists the served worlds by ID. In the JSON body of `POST /v1/chat/completions`,
  `model` selects the world by ID. For example, `"model": "debate"` selects the world whose
  `world.json` has `world.id` set to `debate`.
- `stream: true` sends server-sent events ending in `finish_reason: "stop"` and `data: [DONE]`.
  Each agent message arrives as `**@agent** · provider/model` followed by its text. Both response
  formats omit trailing `<world>pass</world>`, `done` and `stop` tags from the displayed reply.
  Notices, `blocked` and errors arrive as
  `> …` lines in the reply text with status 200.
- Only the last message, which must come from the user, is sent to the world. The runner joins
  text parts of array content. Agents keep their own memory.
- DeepSeekHarness chats have separate agent sessions, router history and unfinished turns.
  The server uses `x-deepseek-harness-session-id` when present. For `deepseek-harness/` clients
  without that header, it puts a random ID in a hidden Markdown reference definition at the
  start of each reply. A follow-up resumes the chat using the latest such ID in assistant history.
  A request without a marker starts fresh, including the first message in a pre-upgrade chat,
  a retry without any saved reply or a conversation that lost its history. Copying the raw
  assistant history into a new chat also copies its ID.
- Harness can append a `<system-reminder>` after your message. The runner skips these trailing
  reminders and sends your text. It answers Harness's background session-title request locally
  with the first 80 characters of the opening message, without starting an agent turn.
- Other clients without a session header share the world's command-line conversation.
- The server queues requests per world. A request for a conversation locked by another process
  returns 409. Closing the request (the UI's stop button) aborts the run. The next request
  in that conversation resumes saved turns.
  If its last user text matches the interrupted run's last user text, the server returns the resumed
  result once. Matching ignores trailing whitespace, as the router does when saving messages.
  Different text starts a new request after recovery. Once a run finishes, repeating its prompt
  starts a new run.
- There is no API key: any `Authorization` header is ignored. **Any local process, and any Docker
  container that can reach `host.docker.internal`, can run the served worlds on your Claude and
  ChatGPT subscriptions and your agent-cli API keys.** Serve only while you trust what runs on the
  machine. Requests whose `Host` is not `127.0.0.1`,
  `localhost`, `[::1]` or `host.docker.internal` with the server's port, or whose body is not
  `application/json`, are refused, so web pages cannot reach the endpoint.
- Ctrl-C (or SIGTERM) stops runs and backends; unfinished turns resume on the next request. A second
  signal exits at once.

Connecting a UI (try a scratch copy of a world first, since every request enters agent memory):

- Base URL `http://127.0.0.1:8787/v1`; from a container on Docker Desktop (macOS, Windows)
  `http://host.docker.internal:8787/v1` (not Docker Engine on Linux). API key: any text
  (it is ignored).
- Turn off side requests that would each run the workflow: title, tag and follow-up generation
  (Open WebUI: Admin → Settings → Interface; LibreChat: `titleConvo: false` on the endpoint).
- A workflow can take minutes; raise the UI's client timeout if it gives up first (Open WebUI:
  `AIOHTTP_CLIENT_TIMEOUT`). Streaming replies send a keep-alive comment every 15 seconds.
- When Codex retries a rate-limited request (HTTP 429), streaming chats show which agent is
  waiting and the retry attempt. When the CLI reports a delay, the notice includes the wait
  and the retry time in the runner's time zone. It warns if the turn will time out first.
  Non-streaming clients receive notices with the finished reply. Codex controls the retries.

## Chat

```bash
agent-world chat --world my-world
```

Each line typed is one message, run exactly like `agent-world "<message>"`, so agents continue
their sessions across lines. The world's lock is held only while a message runs; `serve` or a
command run can use the world between messages. A bad world fails at startup (exit 1); a blocked
run, a backend error or a locked world prints the reason and the chat continues.

- `/reset` clears the router's run state and saved turns (sessions kept), `/help`, `/exit` or
  Ctrl-D. Other `/…` lines are refused, not sent.
- Ctrl-C stops the running message and kills its backend CLIs; unfinished turns resume with the
  next message. A second Ctrl-C while it is still stopping exits at once (130). Ctrl-C at an empty
  prompt ends the chat; on a partly typed line it clears the line.
- Piped input works (no prompt is shown): `printf 'First\nSecond\n' | agent-world chat`.

## Creating a world

```bash
agent-world init direct-handoff --dir my-world
```

`init` with no pattern lists the ten patterns: broadcast, direct-handoff, multi-agent-fan-out,
fan-in-collector, sequential-pipeline, intent-router, fsm-state-token, debate-ping-pong-loop,
orchestrator-worker and free-mention. It writes `.agent-world/world.json` (world id from the folder
name), each agent's prompt and `agent-world-runner.json` with every agent on `codex`; edit the
file to use other backends. It refuses (exit 1, nothing written) when `.agent-world/` or `agent-world-runner.json` already exists.

- Generated prompts include the role, task and routing instructions for each step.
- Broadcast, multi-agent-fan-out, fan-in-collector and orchestrator-worker enable
  `parallelDispatch`. In a new fan-in-collector world a plain request runs researcher, analyst,
  then collector. Addressing both lanes on separate lines starts them together, each once.
  Use the plain request when the analyst must see the research before starting.
- For a custom graph or different backend, edit the generated files.

## Routing

Set `workflow.routing` in `.agent-world/world.json`. The existing `world.mode` is independent.
The following defaults apply to newly initialized worlds.

| Routing | Patterns | Who speaks next |
| --- | --- | --- |
| `deterministic` | direct-handoff, sequential-pipeline, broadcast, multi-agent-fan-out, fan-in-collector, orchestrator-worker | The router runs all outgoing branches. Mentions in replies are ordinary text. |
| `guided` | intent-router, debate-ping-pong-loop, fsm-state-token | One outgoing edge advances automatically. At a fork the agent must choose exactly one destination. |
| `free-mention` | free-mention | Address any one peer or finish with the stop token. Newly generated peers share global context within the context limit. |

A plain request starts at the configured entry by default. Human mentions still use the existing
entry rules, including `edges.human` where present. Use one entry for review workflows so callers
cannot skip review. Free-mention requires its matching pattern, no edges or prerequisites and one
node per agent. Graph patterns accept either graph mode.

- Fixed pipelines should be acyclic. Deterministic routing runs each node once per run, apart
  from host-action continuations. A join needs an incoming edge from a completed step and all
  its `requires` nodes complete. List every required lane. The router rechecks earlier edges when
  inputs arrive. Use one final collector to combine branches.
- At a guided fork or in free discussion, start a line with one `@agent` or use one
  `<world>TO: agent</world>` tag. Missing, ambiguous, unknown or off-graph choices block
  (exit 2). There is no implicit return to the sender. Use distinct agents for fork destinations.
- A final graph step finishes automatically once no other work or errors remain.
  If a nonterminal step needs clarification, it can ask and end with `<world>pass</world>`
  (or the configured stop token). The run blocks with `clarification_required`. Send a complete
  request with the missing information to start again. The guided FSM entry can finish with a
  stop token, as can any free discussion peer. Keep finish and handoff separate.
- Set `world.turnLimit` to a positive integer. A loop that needs another turn at the limit
  blocks with `turn_limit_reached`. A parallel batch also respects the remaining budget.

### Review until approved

For a world with writer, reviewer and publisher agents, use this `workflow` object. Give the
publisher global context so it sees the approved draft as well as the review.

```json
{
  "type": "custom-dag",
  "routing": "guided",
  "entry": "writer",
  "nodes": {
    "writer": {"agent": "writer", "instruction": "Draft or revise using the latest feedback."},
    "reviewer": {"agent": "reviewer", "instruction": "Check the latest draft. Choose @writer for fixes or @publisher for approval."},
    "publisher": {"agent": "publisher", "instruction": "Return the approved draft."}
  },
  "edges": {
    "human": ["writer"],
    "writer": ["reviewer"],
    "reviewer": ["writer", "publisher"],
    "publisher": []
  }
}
```

```mermaid
flowchart LR
    Writer --> Reviewer
    Reviewer -->|@writer with feedback| Writer
    Reviewer -->|@publisher on approval| Publisher
```

The writer sends plain text. The router gives each revision to the reviewer. Only a reviewer
decision naming the publisher advances to publication. The reviewer judges the content.

### Existing worlds

Omit `workflow.routing` to keep the earlier behavior, including mention-driven handoffs,
automatic replies to an eligible previous sender and the existing stop rules. The checked-in
debate example uses these rules. No migration is needed. Try new modes in a separate world.
Switch between completed runs with no pending turns. Align system prompts and start fresh
sessions if necessary (see [Sessions and memory](#sessions-and-memory)). To revert, restore the
old config and prompts together. Older runners ignore the field and need the old prompts.

## Configuration

`agent-world-runner.json` next to `.agent-world/`:

```json
{
  "agents": {
    "pro": {"provider": "claude", "model": "sonnet"},
    "con": {"provider": "codex"},
    "judge": {"provider": "agent-cli", "model": "google/gemini-2.5-flash"}
  }
}
```

- A `router` entry left from llm-router is ignored.
- Every agent in `world.json` needs an entry, checked before anything runs. Keys are agent ids;
  display names (`agents.<id>.name`) are mapped back to ids.
- `provider` is `claude`, `codex` or `agent-cli`. `ollama` is refused (no longer supported); use
  `agent-cli` with `ollama/<model>` instead.
- `model` is optional (the CLI default). For `agent-cli` it is `<llm-provider>/<model>`, split on
  the first `/`, with the LLM provider `openai`, `anthropic`, `google`, `azure` or `ollama`.
  - `openai` alone, or no `model`, uses agent-cli's default model.
  - For `azure` the model is the Azure OpenAI deployment name, e.g. `azure/gpt-6-luna`. Set
    `AZURE_OPENAI_API_VERSION` to a version your resource supports: agent-cli's fallback
    (`2024-10-21-preview`) may be rejected. Azure turns run with `--reasoning-effort none`: gpt-6-luna
    refuses tool definitions with any reasoning effort on chat completions. Only gpt-6-luna is
    verified; a non-reasoning deployment may refuse the parameter.
  - For `ollama` no key is needed; `OLLAMA_BASE_URL` is passed, defaulting to
    `http://localhost:11434/v1`. The model must call tools reliably (agent-cli ends each turn with a
    `final_answer` tool call): `gemma4:e4b` worked, `llama3.2:3b` failed with `max_iterations`.
  - An agent-cli agent's id may use only letters, digits, `-` and `_`, because it names the agent's
    workspace folder.
- The `agent-cli` executable is `agent-cli` on PATH, or `AGENT_CLI_BIN`.
- `world.json`'s `dispatch.model`, `dispatch.tools` and `subagentType` are ignored.

## Backends

### Runner profiles

New Codex and Claude Code sessions use separate local profiles. Each operating system user
signs in once per backend across worlds. Run only the setup for the backend you use.

**Codex** — sign in with ChatGPT.

```bash
(umask 077 && mkdir -p "$HOME/.agent-world-profiles/codex")
CODEX_HOME="$HOME/.agent-world-profiles/codex" codex login
```

**Claude Code** — use your claude.ai subscription.

```bash
(umask 077 && mkdir -p "$HOME/.agent-world-profiles/claude")
CLAUDE_CONFIG_DIR="$HOME/.agent-world-profiles/claude" claude auth login
```

Keep these variables scoped to the login command. The runner sets them for its child processes.
Exporting them globally would point your interactive tools at the runner's history. Each profile
has its own settings and model defaults. The runner never copies credentials. Login errors show
the command to run. After signing in, the next request resumes unfinished work. A new CLI message
also submits a new request, so avoid repeating a pending question.

Under the [Codex](https://learn.chatgpt.com/docs/environments/network-file-systems) and
[Claude Code](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts)
defaults, new sessions stay out of the personal desktop thread list and Claude Code's personal
`/resume` list. This separates local histories only. Managed storage overrides, custom wrappers
and service retention policies can affect where data lives. Keep the profile directories private,
owned by your account, and free of symlinks. Protect them like credentials.

**Upgrades.** IDs saved before isolation continue under their original CLI settings.
Keep using the same environment for them. They remain visible in personal history and may
update on follow-up. To start an agent in isolation without its earlier memory, first finish
pending work, back up the conversation's `sessions.json` and remove only that agent's entry
between runs. A new independent HTTP chat starts isolated. Reset keeps existing IDs.
No personal history is moved or deleted.

**Rollback.** Back up world state before upgrading. Older versions drop the profile field and
may replace IDs they cannot find. Stop all writers and restore the matching pre-upgrade snapshot
when rolling back. Keep a separate copy of newer state to resume with this version. Avoid running
both versions on one world.

### Provider behavior

- **Claude:** Claude Code in `--print` mode with customizations, hooks, MCP, slash commands and all
  tools off. Runs only when `claude auth status` reports a claude.ai subscription login. The agent's
  system prompt goes with every call (`--system-prompt-file`), but a resumed session keeps the prompt
  it started with.
- **Codex:** one `codex app-server` process per turn with every tool feature off (shell, web, image,
  plugins, MCP, …), read-only sandbox, approvals never. Runs only with a ChatGPT account. The system
  prompt is sent only when the thread starts (Codex keeps it). An explicit agent model is sent
  on every turn. When a new or resumed thread inherits a model missing from the account's complete model
  list, the runner uses the default model listed for that account.
- **agent-cli** (the user's own CLI): one `agent-cli` process per turn, in the agent's own workspace
  `.agent-world-runner/agent-cli/<id>/`, with `--stream-off --tool-permission read --web-search false`.
  - The system prompt is written to the workspace's `AGENTS.md` before every turn. agent-cli adds
    it after its own built-in prompt and rebuilds both every turn, so an edited prompt applies on
    the next turn, in the same chat.
  - The turn text is passed as one argument after `--`. A text over 100 000 bytes fails with
    `TURN_TOO_LARGE`. Other local users can see the text in the process list.
  - Billing: every turn is an API call billed to the LLM provider's key. agent-cli resends the whole
    chat each turn with no compaction, so cost grows with the chat's length. A chat that outgrows
    the model's context fails every turn; remove the agent's `sessions.json` entry to start a new
    chat. After a lost chat, a restart whose full context is over 100 000 bytes fails the same way
    until the next run.
  - Tools: agent-cli agents are not text-only. agent-cli blocks file writes and shell commands, and
    file reads stay inside the agent's workspace. Its `web_fetch` tool stays on and can GET any URL,
    localhost and LAN hosts included; agent-cli has no flag to turn it off.
- CLIs get an allowlisted environment. Claude Code and Codex never receive `ANTHROPIC_API_KEY` /
  `OPENAI_API_KEY`. agent-cli receives only its LLM provider's variables (`OPENAI_API_KEY`,
  `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`, or for Azure `AZURE_OPENAI_API_KEY`,
  `AZURE_OPENAI_RESOURCE_NAME`, `AZURE_OPENAI_API_VERSION` if set, and `AZURE_OPENAI_DEPLOYMENT_NAME`
  set from the model; for Ollama only `OLLAMA_BASE_URL`), plus `AGENT_CLI_GLOBAL_SKILLS=false`, which a workspace
  `.env` cannot override. A missing key fails the turn with `AGENT_CLI_KEY_MISSING: <name>`.
- Claude Code and Codex agents are text-only. For every agent, a `host_action` request is answered
  `denied` and the run continues; each denied retry is still a backend call, bounded only by the
  world's `turnLimit`.

## Sessions and memory

- An agent's first turn starts a session; later turns, runs and command invocations continue it.
- The backends keep each session's history and memory. agent-world-runner stores the provider,
  session id and, for isolated subscriptions, the owning profile per agent, and resuming a session keeps the backend's prompt cache warm.
- A continued session receives the router's scoped context messages after the agent's own last
  message, or the whole scoped context when the agent has no message in it (its first turn of a
  run, since the router's context covers one run). It always receives the message that routed the
  turn, and never its own earlier messages. A new session receives the whole scoped context. Each
  turn's text ends with guidance for its routing mode. Worlds without the field still ask for
  each handoff on a separate line.
  - In a parallel world, a message another lane posts while an agent is writing its reply is not
    sent to that agent's next turn in the same run, unless it is the message that routed that turn. The same goes, in `agent` scope, for a required
    node's message older than the agent's own last message, when one agent owns several nodes.
    The generated patterns avoid both; custom graphs may not.
- A changed model applies on the next turn in the same session. Removing `model` from a Codex
  agent restores the CLI's model selection and account fallback.
- A Claude Code or Codex session keeps the system prompt it started with; an edited prompt does
  not restart it. agent-cli applies an edited prompt on the next turn in the same chat. To apply an edited prompt, remove that agent's entry from
  `.agent-world-runner/sessions.json` between runs (a running run rewrites the file). The agent then starts
  a new session with the new prompt, without its earlier memory.
- A changed provider starts a new session, with the notice `@<agent> backend changed`.
- If the backend no longer has the session (Claude "No conversation found…", Codex "no rollout found
  for thread id…", agent-cli "Missing chat session file…"), agent-world-runner starts a new one, sends the full
  scoped context and prints `@<agent> lost its earlier memory`. Other failures keep the session.
- `CODEX_THREAD_BUSY` means another Codex process has the agent's thread open for writing.
  Release that thread and retry in the same chat to finish the saved turn.
- The router's context is per run; with `contextScope: global`, messages beyond `contextLimit` that
  arrive between two turns of an agent are never delivered (router behaviour).
- Claude and Codex sessions persist in [their profiles](#runner-profiles) with the same working
  folder (`.agent-world-runner/workdir`). agent-cli chats live in the agent's
  workspace, `.agent-world-runner/agent-cli/<id>/.agent-world/chats/<chat id>/`.

## Recovery and state

State lives in `<world>/.agent-world-runner/` (safe to delete; deleting `sessions.json` forgets agent memory):

- `chats/<hash>/` — each isolated chat has its own copy of the files below and its own
  `agent-world-state.json`. The shared conversation uses `.agent-world/agent-world-state.json`.
  The CLI's `--reset` applies to the shared conversation.
- `lock` — one run per conversation at a time across processes.
- `sessions.json` — each agent has a provider and session id. New subscription sessions also
  carry `"profile": "runner"`. An absent profile on a subscription ID selects the original CLI
  environment. Other historical fields are dropped on the next write.
- `inflight/` — every instruction the router returns, saved until the router accepts its
  completion, with the backend's answer once it exists.
- `agent-cli/<id>/` — an agent-cli agent's workspace: `AGENTS.md`, its chats, and the
  `.env.example` agent-cli writes there.
- `workdir/` — empty backend working folder. (An `ollama/` folder from an earlier version is
  unused.)

A failed or interrupted run leaves its unfinished turns in `inflight/`. The next run first drops
saved turns the router no longer has pending (notice), finishes the rest (a saved answer is
completed without calling the backend again), lets that earlier run settle, and only then sends the
new message. For an HTTP retry matching the interrupted message, recovery itself answers the
request. If the earlier run still has pending work, the router adds a new message to it. If
recovery fails, the new message is not sent; send it again. `--reset` clears the router's run state
and `inflight/` but keeps agent sessions. Recovery reads the router's state through the same in-process
call.

## Moving a world from llm-router

A world made by llm-router has `llm-router.json` and `.llm-router/`. The runner refuses it with an
error that names the fix. Move it once, from the world folder:

```bash
mv llm-router.json agent-world-runner.json
```

```bash
mv .llm-router .agent-world-runner
```

Codex and agent-cli agents keep their sessions. Claude agents start with no memory and print
`@<agent> lost its earlier memory` on their next turn: Claude Code keeps sessions by working folder,
and that folder (`.agent-world-runner/workdir`) moved. The world's transcript and routing state in
`.agent-world/` are unchanged. `LLM_ROUTER_*` environment variables are no longer read; use
`AGENT_WORLD_RUNNER_DEBUG` and `AGENT_WORLD_RUNNER_TURN_TIMEOUT_MS`.
