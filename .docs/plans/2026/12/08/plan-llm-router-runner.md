# AP: llm-router runner

> Shared interactive history for new sessions is superseded by [isolated profiles](../12/plan-isolate-runner-sessions.md).

REQ: `.docs/reqs/2026/12/08/req-llm-router-runner.md`

Story Git base: empty repository (`git init` at story start; no commits before this story).
Router under test: agent-world-skill commit `07a5415`.

## Outcome

A zero-dependency Node.js command (`llm-router "<message>"`) that drives agent-world-skill's router
through its file interface and executes each agent turn on a session-backed backend adapter
(Claude Code, Codex app-server, Ollama).

## Boundaries and decisions

- **Runtime:** TypeScript with only erasable syntax, run directly by Node ≥ 22.18 (built-in type
  stripping); tests with `node:test`. No build step, no npm dependencies.
- **Router boundary:** the router is a subprocess: `node <router> file --request <req> --result <res>`
  in the world folder, with `AGENT_WORLD_CONFIG` and `AGENT_WORLD_STATE` removed from its
  environment. Requests go under `.agent-world/handoffs/requests/`; completions use the paths the
  router's `responseContract` gives. A non-zero router exit is fatal (the router writes no result).
  All router calls go through one serial lock (its state file has no locking).
- **Config:** `llm-router.json` in the world folder:
  `{ "router": "<path to agent-world-router.js>", "agents": { "<agent id>": { "provider": "claude" | "codex" | "ollama", "model"?: string, "baseUrl"?: string } } }`.
  `router` may also come from `AGENT_WORLD_ROUTER`. `model` is required for Ollama. At startup the
  runner reads `.agent-world/world.json` (read-only) to check every world agent is configured and to
  map display names to ids (the instruction's `agent` field is `agents.<id>.name` when set).
- **Run lock:** `.llm-router/lock` is created exclusively with the pid; a live holder refuses the run;
  a lock whose pid is dead is replaced.
- **Runner state** (`.llm-router/` in the world folder; local, rewritable, no migration contract):
  - `sessions.json`: `{ agents: { <id>: { provider, model, promptHash, sessionId, seen: string[] } } }`,
    written atomically (temp + rename) under the serial lock. A different provider, model or
    `promptHash` starts a new session.
  - `inflight/<turnId>.json`: every `agent_instruction` the router returns is saved on receipt (also
    each turn of a batch); after the backend answers, the answer is written into the same file; the
    file is deleted after the router accepts the completion. Recovery completes a saved answer
    without calling the backend again.
  - `workdir/`: fixed empty folder used as backend cwd, so Claude Code sessions stay resumable and no
    project CLAUDE.md/AGENTS.md is loaded.
  - `ollama/<sessionId>.json`: Ollama chat histories.
- **Seen keys:** `id` plus a hash of sender and content, so a router `reset` that restarts message ids
  does not hide new messages. Messages become seen only after the turn succeeds.
- **Turn text** (built while holding the agent's lock):
  - New session (first turn, or after loss/prompt change): every scoped `context` message, including
    the agent's own.
  - Continued session: `context` messages not in `seen` and not sent by the agent, plus `routedFrom`
    always.
  - Always: workflow node, instruction, allowed next agents, and the closing directive "Now produce
    ONLY @<agent>'s next message. If you hand off, mention the target agent at the start of its own
    paragraph and stop after that handoff." (the router's ending minus its host-action sentence).
  - The system prompt is sent at session start (Codex `developerInstructions` on `thread/start`,
    Ollama first history message). Claude gets `--system-prompt-file` on every call, because its
    default prompt snapshot only lasts until the conversation is compacted.
  - A new session caused by a changed system prompt prints `notice: @<agent> system prompt changed;
    starting a new session`.
- **Adapter contract:** `send({ sessionId?, systemPrompt, text, model, timeoutMs }) → { sessionId, text, model }`;
  throws `SessionLost` only for the backend's "session not found" error shape recorded by the
  Phase 1 probe; other failures throw `BackendError` with a short code.
- **Environment:** each CLI runs with an allowlisted environment (shiqu's lists: PATH, HOME, USER,
  locale, temp, proxy/CA vars, `CLAUDE_CONFIG_DIR`/`CODEX_HOME`), so `ANTHROPIC_API_KEY` and
  `OPENAI_API_KEY` never reach it; the auth check and the generation call use the same environment.
- **Claude adapter:** adapted from shiqu-docker's `claude-runner.ts`: isolation flags (`--safe-mode`,
  empty setting sources, `forceLoginMethod: claudeai`, hooks off, strict empty MCP, `--tools ""`, no
  slash commands, `--permission-mode dontAsk`), `--print --output-format stream-json --verbose`.
  `claude auth status` must report `authMethod: claude.ai` and `apiProvider: firstParty` (once per
  command run). The `init` message must list no tools and no MCP servers. New session:
  `--session-id <uuid>`; continuation: `--resume <id>`; `--system-prompt-file` on both.
- **Codex adapter:** adapted from shiqu-docker's `codex-runner.ts`, one app-server process per turn:
  `codex app-server --listen stdio://` with shiqu's disabled features plus `image_generation` off
  (no `code_mode_host`); `account/read` must report a `chatgpt` account; server-initiated requests are
  refused; any tool item (including `imageGeneration`) fails the turn. New session: `thread/start`
  (persisted, `approvalPolicy: never`, read-only sandbox, cwd = workdir, MCP servers disabled,
  `developerInstructions`); continuation: `thread/resume { threadId }` with the same isolation
  settings; after either, the `modelProvider` and `mcpServerStatus/list` checks are repeated.
  Shutdown: close stdin, wait for exit up to 10 s, then kill the process group.
- **Ollama adapter:** `POST {baseUrl}/chat/completions` (default `http://localhost:11434/v1`), history
  file per session; a missing history file for a stored id is `SessionLost`.
- **Host actions:** answered with `{ "command": "complete", "actionId", "content": { "status":
  "denied", "summary": "llm-router runs agents text-only and does not execute host actions" } }`;
  a notice prints; the loop continues with the router's next result.
- **Concurrency and recovery:**
  - Batch turns run in parallel; a per-agent lock serializes turns of the same agent.
  - After a fatal error or SIGINT no new turn is started: turns already running finish and are
    completed; any instruction the router returns from then on stays saved in `inflight/`. SIGINT
    kills running backend processes; their turns stay in `inflight/`.
  - Each command run first reconciles `inflight/` with the router's `state` command (an undocumented
    compatibility output, pinned by the tested router commit): a file is kept only when a pending
    turn has the same id, agent, `runId` and `sourceMessageId` = saved `routedFrom.id`; others
    (already completed, removed by a reset, or ids reused after an outside reset) are deleted with a
    notice. The `state` result file is deleted after reading.
  - The run then finishes the remaining saved turns (in parallel; the per-agent lock keeps each
    agent's turns in saved order) and drives every result they return through the normal loop until
    that run settles, then sends the new message. If the old run still has pending work at that
    point, the router adds the new message to that run (router behaviour; documented).
  - When the backend answers, the answer and the session update (new `sessionId`, seen keys) are
    written into the inflight file and applied to `sessions.json` immediately, so a later router
    failure never loses a new session id.
  - A recovery failure exits 1 before the new message is sent; the user sends it again (documented).
  - `llm-router --reset` takes the run lock, runs the router's `reset` command and clears `inflight/`; it keeps
    `sessions.json` (agent memory). This is the only documented escape; the runner never tells users
    to run a raw router reset.
  - An `idle` with `awaitingTurns` that are not in flight in this process and not saved prints a
    recovery message (`llm-router --reset`) and exits 1.
  - Host-action denials are not capped beyond the world's `turnLimit`; each denied retry is a
    backend call (documented).
  - Each turn has a timeout (default 10 minutes, `LLM_ROUTER_TURN_TIMEOUT_MS`).
- **Output and exit codes:** each agent message prints as `@<agent> (<provider>/<model>):` then the
  text; `ignoredMentions`, host-action denials and session losses print as notices. Exit 0 on `done`
  or settled `idle`, 2 on `blocked`, 1 on errors. `LLM_ROUTER_DEBUG=1` prints each turn's text and
  session id to stderr.
- **Size budget:** runner source target ≤ 600 lines, hard limit 700, checked with
  `wc -l src/*.ts src/adapters/*.ts`. Above 700, simplify before continuing (first candidates: shared
  CLI process helper for both adapters, fewer output formats); the REQ's "about 600" allows the
  600–700 band.

## Risks

- Codex `thread/resume` and Claude `--resume` across separate processes are assumed from help/schema;
  the missing-session error shapes are unknown. → bounded first SS probe records both.
- Live runs spend subscription quota. Budget: the E2E debate world bounds itself to one pro/con
  exchange before the judge; at most the three E2E scenarios once each (≤ 10 turns).
- CLI upgrades can change protocols; the adapters fail closed with `INVALID_PROTOCOL`.
- Ollama's OpenAI-compatible endpoint truncates long histories at the model's context size; documented.
- Persisted sessions appear in the user's Claude `/resume` list and Codex thread list; documented.
- Global-scope context is capped by the router's `contextLimit`; messages beyond it between two turns
  of an agent are never delivered (router behaviour, with or without sessions); documented.
- One-way changes: none (new project, local files only).

## Phased Tasks

### 1. Feasibility: sessions continue across processes

Probe results (2026-12-08, Claude Code 2.1.332, codex-cli 0.174.0): both passed.

- Claude: `--session-id` then `--resume` in a second process (same cwd, isolation flags, haiku)
  recalled the fact. Unknown session: exit 1, no `init` message, a `result` with
  `subtype: error_during_execution` and `errors: ["No conversation found with session ID: <id>"]`.
- Codex: persisted `thread/start`, then `thread/resume` + `turn/start` in a second app-server process
  recalled the fact. Unknown thread: JSON-RPC error `-32600` "no rollout found for thread id <id>"
  (a malformed id gives `-32600` "invalid session id: …", not treated as loss). The app-server exited
  within 30 ms of stdin closing.

- [x] Probe (scratch, not committed): Claude `--print --session-id <uuid>` then a second process with
      `--resume <uuid>` from the same cwd recalls a fact from turn one; record the error output of
      `--resume` with an unknown uuid. Decision: if recall fails, or the unknown-session error cannot
      be told apart from other failures, stop and return to AR (fallback: runner-sent history for
      Claude).
- [x] Probe: Codex `thread/start` (persisted) in one app-server process, shut down by closing stdin
      (record whether it exits on EOF); `thread/resume` + `turn/start` in a second process recalls
      the fact; record the error for an unknown thread id. Decision: same as above for Codex.

### 2. Runner core with fake backends

- [x] `package.json` (name, `bin: { "llm-router": "src/cli.ts" }`, `engines.node >=22.18`,
      `test` script `node --test test/`), `.gitignore` (`.llm-router/`, `node_modules/`).
- [x] `src/config.ts`: load and validate `llm-router.json`; check against `world.json` agents; name→id.
- [x] `src/router-client.ts`: write request, run router with cleaned env, read result.
- [x] `src/state.ts`: run lock, `sessions.json` (atomic), seen keys, `inflight/`.
- [x] `src/prompt.ts`: build turn text from an `agent_instruction` and the session state.
- [x] `src/runner.ts`: result loop, locks, batch handling, host-action denial, session-loss retry,
      inflight recovery, terminal results.
- [x] `src/cli.ts`: arguments (`llm-router [--world <dir>] <message>`, `llm-router --reset`), output,
      exit codes, SIGINT, debug output.
- [x] Tests (`test/prompt.test.ts`, `test/runner.test.ts`) against the real router with scripted fake
      adapters and fixture worlds:
      - debate run to `done`;
      - follow-up reuses sessions, sends only unseen non-own messages, always includes `routedFrom`;
      - host action is denied, the run continues, and a follow-up message runs normally;
      - off-edge mention → `blocked`, exit 2;
      - fan-out world runs batch turns in parallel with per-agent serialization;
      - backend failure → exit 1, no completion for that turn; the next run finishes the saved turn
        first (driving the old run's follow-up turns), then the new message, in both a serial and a
        parallel world;
      - a saved answer whose router completion failed is completed on recovery without a new
        backend call;
      - a stale inflight file (turn already completed, or removed by `llm-router --reset`) is dropped
        with a notice and the run proceeds;
      - router non-zero exit → exit 1;
      - unconfigured agent and display-name mapping are checked before any backend call;
      - session loss retries with full context (own messages included) and prints the notice;
      - a changed system prompt starts a new session;
      - a second run while the lock is held is refused.

### 3. Backend adapters

- [x] `src/adapters/claude.ts`; tests with a fake `claude` executable (via `CLAUDE_BIN`): non-subscription
      login refused before any generation call; init listing a tool fails the turn; the recorded
      missing-session error → `SessionLost`; another failure → `BackendError`.
- [x] `src/adapters/codex.ts`; tests with a fake app-server (via `CODEX_BIN`): non-ChatGPT account
      refused; the recorded missing-thread error → `SessionLost`; a tool item fails the turn.
- [x] `src/adapters/ollama.ts`; tests with a local fake HTTP server: history continues; a missing
      history file → `SessionLost`.

### 4. Example world and docs

- [x] `examples/debate/`: world (pro → con → judge, one exchange), prompts, `llm-router.json` with
      pro = claude, con = codex, judge = ollama.
- [x] Living doc `.docs/llm-router.md`: behaviour, config, state files, session rules, host-action
      denial, recovery, exit codes, limits (Ollama truncation, session lists, global-scope cap, ignored
      `dispatch.*`, tested router commit). Short `README.md` pointing to it.
- [x] E2E spec `.docs/tests/test-llm-router-runner.md` (created with this plan).

## Validation

- Unit/integration: `npm test` (node:test; no network, no subscriptions); size gate with `wc -l`.
- E2E (live, spends quota within the budget above): `.docs/tests/test-llm-router-runner.md`.

## Milestones

- `123392e` docs: REQ, AP, E2E spec (AR passed round 3).
- `a9067a7` runner, adapters, example world, tests, living doc. Verification: `npm test` 28/28 pass;
  size 634 lines; per-agent lock test mutation-checked (fails with the lock removed).
- CR round 1 fixes (uncommitted until CR passes): Claude `auth status` parsed as whole multi-line
  JSON (blocking); queued same-agent turns skip once stopping; lock created by hard link; router run
  detached from the terminal's SIGINT; host-action notice while stopping; `done` after a recovered
  `blocked` exits 0; Codex kills at once on failure and resumes with `excludeTurns`; Claude
  `--no-chrome`; tests for indented auth output, `OPENAI_API_KEY` isolation, model change and
  session kept on other failures.
- `db10832` CR round 1 fixes (CR passed round 2). TT: `npm test` 29/29 pass; size 646 lines.
- ET (live, 2026-12-08; Claude Sonnet 5.5 via subscription, Codex gpt-6.2-sol via ChatGPT, Ollama
  gemma4:e4b): scenario 1 done, exit 0, 28.7 s, three sessions; scenario 2 done, exit 0, all three
  session ids unchanged, pro's debug turn text held only the new human message; scenario 3 printed
  `@judge lost its earlier memory`, judge got a new session id, done, exit 0. 9 agent turns of the
  10-turn budget.
