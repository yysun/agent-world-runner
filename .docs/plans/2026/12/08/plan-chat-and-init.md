# AP: interactive chat and workflow scaffolding

REQ: `.docs/reqs/2026/12/08/req-chat-and-init.md`

Story Git base: `da3b5da` (end of story openai-endpoint).

## Outcome

`llm-router chat` holds a terminal conversation with a world through the existing run path.
`llm-router init <pattern>` writes a runnable world for one of agent-world-skill's ten canonical
patterns, proved by the skill's own eval script.

## Boundaries and decisions

- **Command words (`src/cli.ts`):**
  - `argv[0]` of `serve`, `chat` or `init` always selects that command. This replaces the
    `f196327` rule; the user confirmed `serve` stays, with no `server` alias.
  - A first argument that is one word of letters and dashes (no spaces, so the user did not quote a
    sentence) within Levenshtein distance 2 of `serve`, `chat`, `init` or `reset` is refused:
    `unknown command "server"; did you mean "serve"? Quote a message that starts with this word.`
    Exit 1, and the world is never opened.
  - `--help` prints usage for all commands.
- **Shared output:** move the command line's `Output` (stdout messages, stderr notices,
  `LLM_ROUTER_DEBUG`) into `src/run-world.ts` as `terminalOutput()`, used by the one-shot command
  and by chat.
- **Chat (`src/chat.ts`, `chat(world)`):**
  - `readline` on stdin, iterated with `for await`, so piped lines run one after another. The
    prompt `you> ` is shown only on a terminal.
  - Per message: `openWorld(dir)`, then `run`, then `release` in `finally`. The lock is held only
    while a message runs. `ConfigError` and `LockError` print `error: …` and the chat continues.
  - The run's exit code is not the chat's exit code: blocked and failed runs print their notices
    and the chat continues. The chat exits 0 at `/exit`, at end of input, or on Ctrl-C at the
    prompt.
  - Ctrl-C: one handler is attached to both `rl` `SIGINT` (terminal) and `process` `SIGINT` (piped).
    While a run is active it aborts the run's controller, calls `killAll()` and prints
    `notice: interrupted; unfinished turns resume on the next message`; the next message recovers
    the saved turn. With no run active it ends the chat.
  - Commands: `/exit`, `/reset` (`openWorld(dir).reset()`, then release), and `/help`. Any other
    `/…` line prints `unknown command; /help lists commands` and is not sent. Empty lines are
    ignored.
  - Chat runs worlds directly, not through `serve`, so it needs no server or key.
- **Init (`src/init.ts`, data in `src/templates/patterns.ts`):**
  - `init(pattern, dir)`. An unknown or missing pattern lists the ten ids with descriptions and
    exits 1. `--dir` defaults to cwd and is created if missing.
  - Refuses (exit 1, writes nothing) if `.agent-world/world.json`, `.agent-world/prompts/` or
    `llm-router.json` exists.
  - Writes `.agent-world/world.json`, `.agent-world/prompts/<agent>.md`, `.agent-world/world.eval.md`
    and `llm-router.json`, following the canonical shape of `init-agent-world.md`:
    - `world`: id and name are the kebab-cased folder basename, plus stopToken, turnLimit and
      `mode: host_delegated`.
    - `workflow`: type is the pattern id; entry and entryAgent are set; nodes contain only `agent`,
      `instruction` and `requires`; edges is a keyed object; no `enforceEdges`.
    - `parallelDispatch: true` only for broadcast, multi-agent-fan-out, fan-in-collector and
      orchestrator-worker.
    - Agents carry `role`, `promptPath` and the pattern's required `contextScope`.
  - **Pattern data** (agents from the skill's pattern-to-sample mapping; `→` lists edges):

    | Pattern | Graph | turnLimit |
    | --- | --- | --- |
    | broadcast | human→broadcaster→{researcher, critic, planner}→collector (requires all three) | 16 |
    | direct-handoff | human→sender→receiver | 8 |
    | multi-agent-fan-out | human→lead→{qa, security}→collector (requires both) | 12 |
    | fan-in-collector | human→{researcher, analyst} (entry researcher)→collector (requires both) | 12 |
    | sequential-pipeline | human→intake→architect→builder→reviewer→final | 12 |
    | intent-router | human→router→one of {docs, code, ops}; specialists are final | 8 |
    | fsm-state-token | human→state_router↔{planner, executor, reviewer}; state_router stops on `[STATE=DONE]` | 16 |
    | debate-ping-pong-loop | human→pro→con→{pro, judge}; judge final | 8 |
    | orchestrator-worker | human→orchestrator→{worker_a, worker_b}→synthesizer (requires both) | 12 |
    | free-mention | coordinator, researcher, critic; one node each; edges `{}`; entry coordinator | 8 |

  - **Prompts** are generated from one skeleton plus per-agent role text and node instruction:
    - "You are @<id>, <role>."
    - The task.
    - The allowed handoffs, as paragraph-start `@mentions` of the allowed next agents.
    - "Never run tools directly; you have no tools." This satisfies the eval's tool check.
      Unlike skill rule 16, there is no host-action instruction, because llm-router denies host
      actions and every request would waste a turn.
    - Final nodes, and every free-mention agent, end with the stop token. Free-mention agents are
      told to hand off with one peer mention or end with the stop token, never both, and never to
      mention `@human`.
  - **Eval contract:** a generated `world.eval.md` lists the target config, the pattern,
    deterministic checks, and the routing cases the pattern requires as fenced json blocks.
    Cases use only steps the eval harness supports: `user`, and `complete` of a single pending
    `agent_instruction`.
    - The harness cannot complete parallel batch turns. In parallel patterns, cases after a batch
      (collector waits for lanes, synthesizer merges) are covered by llm-router tests (real router,
      fake backends) instead. `world.eval.md` states this.
  - **`llm-router.json`:** every agent is `{"provider": "claude"}`. `router` is the absolute path
    from `AGENT_WORLD_ROUTER` if set, else `<llm-router repo>/../agent-world-skill/skills/agent-world/scripts/agent-world-router.js`
    if that file exists. Otherwise `router` is omitted and init prints how to set it.
  - Init prints the files written and the next commands (`llm-router chat --world <dir>`, and
    editing providers in `llm-router.json`).
- **Validation of templates in tests:** a test generates all ten patterns into temp folders, then
  for each:
  - runs the skill's `agent-world-eval.js` (exit 0, report `PASS`);
  - validates `world.json` against the skill's `world.schema.json` with the skill's installed `ajv`
    (`ajv/dist/2020`, loaded from the sibling clone through `createRequire`; the test fails with a
    clear message if the sibling clone or `ajv` is missing, never skips);
  - runs one message through `run` with fake backends, scripted from the pattern's happy path, to
    `done`. This covers the batch cases the eval cannot.
- **Size:** `npm run size` reports core (`src/*.ts`, `src/adapters/*.ts`) and templates
  (`src/templates/*.ts`) separately. Budgets: `src/chat.ts` ≤ 120 lines, `src/init.ts` ≤ 150, core
  total ≤ 1150, templates ≤ 500.

## Risks

- **A canonical pattern may not route as tabled** (for example fan-in with two entry lanes, or
  fsm's cycle). The first SS task is a bounded probe: write the ten worlds and eval contracts, run
  the eval and the fake-backend happy path. Decision rule: a pattern that fails gets its graph
  fixed within the skill's mapping. If the router cannot express the mapping at all, the pattern is
  dropped from `init` with a note in this plan and the user is told. That would be an AR-level
  change, so the work stops and returns here.
- **Drift from agent-world-skill.** Templates copy the skill's mapping at commit `07a5415`. The
  eval and schema tests catch structural drift when the sibling clone changes; semantic drift in
  prompts is not caught.
- **Ctrl-C handling differs between a terminal and piped input.** Tests cover the piped path by
  sending SIGINT to a spawned chat. The terminal path is exercised in ET under `script` (a
  pseudo-terminal), if available.
- **One-way changes:** none. New files and commands only. The changed command-word rule affects
  only unquoted messages whose first word is a command or near one.

## Phased Tasks

### 1. Templates proved against the skill (probe first)

- [ ] `src/templates/patterns.ts`: data for the ten patterns (agents, roles, scopes, nodes, edges,
      requires, turnLimit, parallel, eval cases, happy-path script).
- [ ] `src/init.ts`: render world.json, prompts, world.eval.md and llm-router.json, with router
      discovery and the no-overwrite check.
- [ ] `test/init.test.ts`:
      - all ten pass `agent-world-eval.js` and the schema;
      - each runs one message to `done` with fake backends;
      - parallel patterns dispatch their lanes as one batch and the join waits for both lanes;
      - the no-overwrite check writes nothing; an unknown pattern lists the ids and exits 1;
      - router discovery writes the `AGENT_WORLD_ROUTER` path when set;
      - `serve` lists a generated world under its kebab-case id.
      Record the probe result here before continuing.

### 2. Chat and command words

- [ ] `src/run-world.ts` `terminalOutput()`; `src/cli.ts` command-word rule, `chat`, `init`,
      `--help`.
- [ ] `src/chat.ts` per decisions.
- [ ] `test/chat.test.ts`, spawning `cli.ts chat` with fake `claude` binaries and piped stdin:
      - two messages, where the second continues the sessions and agents get only unseen messages;
      - `/help`; an unknown `/x` is not sent; `/reset` keeps sessions;
      - a blocked run and a lock held by another process each print a reason and the chat continues;
      - SIGINT during a hanging turn aborts the run, kills the CLI process and keeps the chat
        running, and the next message finishes the saved turn;
      - SIGINT at the prompt and end of input both exit 0;
      - the lock file is absent between messages.
- [ ] Command-word tests:
      - `server`, `chats` and `int` are refused with the hint, and no world is opened;
      - `llm-router "serve me a plan"` runs as a message;
      - `--help` lists serve, chat and init.
      The existing test "serve followed by words is a message" is replaced by these, an intended
      change from the REQ.

### 3. Docs

- [ ] `.docs/llm-router.md`: "Chat" and "Creating a world" sections, and the command-word rule;
      `README.md` quick start using `init` and `chat`; a one-line superseded note on
      `req-llm-router-runner.md`'s "Editing worlds" non-goal; a note on `req-openai-endpoint.md`
      that the `serve`-followed-by-words rule is superseded.
- [ ] E2E spec `.docs/tests/test-chat-and-init.md` (created with this plan).

## Validation

- `npm test`; `npm run size`.
- Live E2E: `.docs/tests/test-chat-and-init.md` (≤ 4 agent turns).
