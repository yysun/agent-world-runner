# AP: interactive chat and workflow scaffolding

REQ: `.docs/reqs/2026/12/08/req-chat-and-init.md`

Story Git base: `da3b5da` (end of story openai-endpoint).

Milestones: `dd2179d` init templates (phase 1) — `npm test` 64/64, core 931 lines, templates 199.
`a8e367f` chat, command words, hand-off notices, docs (phases 2, 2b, 3) — `npm test` 78/78, core 1058 lines (chat 57, cli 127), templates 199.

## Outcome

`llm-router chat` holds a terminal conversation with a world through the existing run path.
`llm-router init <pattern>` writes a runnable world for one of agent-world-skill's ten canonical
patterns, proved by the skill's own eval script.

## Boundaries and decisions

- **Command words (`src/cli.ts`):**
  - The command word is the first argument that is not an option or an option's value. Options
    taking a value are `--world`, `--port` and `--dir`. If that word is `serve`, `chat`, `init` or
    `help`, it selects the command, which parses all the other arguments itself:
    - `serve`: `--world` (repeatable) and `--port`;
    - `chat`: one `--world`;
    - `init`: `<pattern>` and `--dir`;
    - a message: `--world`, `--reset`, `--help`.
    An option that command does not take, such as `--port` with chat, is a usage error (exit 1).
    So `llm-router --world x chat` works. This replaces the `f196327` rule; the user confirmed
    `serve` stays, with no `server` alias.
  - Near-miss refusal: the word is letters and dashes only, within Levenshtein distance 1 of
    `serve`, `chat`, `init` or `reset`, or 2 when both the word and the command have five letters
    or more (SS: distance 2 everywhere refused `test` and `chatty`; the user approved this narrower
    rule during VR, 2026-12-08), and nothing follows it except options or a pattern id.
    `help` is an exact command only, left out of the near-miss set so `llm-router hello` still runs.
    A one-word message that is close to a command must have a second word or go through `chat`.
    Unquoted `help me …` prints usage. Then exit 1 with `unknown command "server"; did you mean "serve"?` (`--reset` for reset),
    and the world is never opened. Multi-word unquoted messages (`what is a monorepo`) still run.
- **Shared output:** move the command line's `Output` (stdout messages, stderr notices,
  `LLM_ROUTER_DEBUG`) into `src/run-world.ts` as `terminalOutput()`, used by the one-shot command
  and by chat.
- **Chat (`src/chat.ts`, `chat(world)`):**
  - At startup `loadConfig(dir)`; a `ConfigError` prints and exits 1. Extra words after `chat` are a
    usage error.
  - `readline` on stdin, iterated with `for await`, so piped lines run one after another. The
    prompt `you> ` is shown only on a terminal. readline is never paused during a run: in raw
    terminal mode Ctrl-C reaches the program only through readline.
  - Per message: `openWorld(dir)`, then `run`, then `release` in `finally`. The lock is held only
    while a message runs. `ConfigError` and `LockError` print `error: …` and the chat continues.
  - The run's exit code is not the chat's: blocked and failed runs print their notices and the chat
    continues. The chat exits 0 at `/exit`, at end of input, or on Ctrl-C at an empty prompt. It
    always ends with `rl.close()` so the loop's `finally` runs; never `process.exit` while a run
    holds the lock.
  - Ctrl-C: one handler is attached to both `rl` `SIGINT` (terminal) and `process` `SIGINT` (piped).
    - During a run, it aborts that run's controller, calls `killAll()` and prints
      `notice: interrupted; unfinished turns resume on the next message`. The next message
      recovers the saved turn.
    - A second Ctrl-C while that run is still stopping exits 130. Like serve, the lock holder is
      then dead, and the next run takes over.
    - At the prompt, a partly typed line is cleared and the prompt shown again; an empty prompt
      ends the chat.
  - Commands: `/exit`, `/reset` (`openWorld(dir).reset()`, then release), and `/help`. Any other
    `/…` line prints `unknown command; /help lists commands` and is not sent. Empty lines are
    ignored.
  - Chat runs worlds directly, not through `serve`, so it needs no server or key.
- **Init (`src/init.ts`, data in `src/templates/patterns.ts`):**
  - `init(pattern, dir)`. An unknown or missing pattern lists the ten ids with descriptions and
    exits 1. `--dir` defaults to cwd and is created if missing.
  - Refuses (exit 1, writes nothing) if `.agent-world/` or `llm-router.json` exists at all, so an old
    eval contract, router state or `.llm-router/` never mixes with a new world.
  - Writes `.agent-world/world.json`, `.agent-world/prompts/<agent>.md`, `.agent-world/world.eval.md`
    and `llm-router.json`, following the canonical shape of `init-agent-world.md`:
    - `world`: id and name are the kebab-cased folder basename (`world` if that is empty), plus
      stopToken, turnLimit and `mode: host_delegated`.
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
    | fan-in-collector | human→{researcher, analyst} (entry researcher); researcher→{analyst, collector}; analyst→collector; collector requires both | 12 |
    | sequential-pipeline | human→intake→architect→builder→reviewer→final | 12 |
    | intent-router | human→router→one of {docs, code, ops}; specialists are final | 8 |
    | fsm-state-token | human→state_router↔{planner, executor, reviewer}; state_router stops on `[STATE=DONE]` | 16 |
    | debate-ping-pong-loop | human→pro→con→{pro, judge}; judge final | 8 |
    | orchestrator-worker | human→orchestrator→{worker_a, worker_b}→synthesizer (requires both) | 12 |
    | free-mention | coordinator, researcher, critic; one node each; edges `{}`; entry coordinator | 8 |

  - **fan-in-collector (AR probe):** with lanes only from `human`, a plain message woke only the
    entry researcher, and its `@collector` was dropped while analyst had not run, so the run ended
    `idle` without a result. A plain message now runs researcher, then `@analyst`, then
    `@collector`: the lanes run in sequence. Mentioning `@researcher` and `@analyst` on separate
    lines still runs them in parallel. The researcher always hands off to `@analyst`, one rule for
    both paths (AR round 2, checked with the router): in parallel, if analyst finishes first, the
    analyst runs a second time before the collector. `world.eval.md` and the living doc state this
    cost.
  - **Stopping agents:** template data marks the agents that end the run (`stops`, kept out of
    `world.json`). These are the final nodes, fsm's `state_router` on `[STATE=DONE]`, and every
    free-mention agent; their prompts carry the stop token. A test asserts that every pattern has
    at least one, because the eval's final-node check is vacuous for fsm's cycle.
  - **Prompts** are generated from one skeleton plus per-agent role text and node instruction:
    - "You are @<id>, <role>."
    - The task.
    - The allowed handoffs, as paragraph-start `@mentions` of the allowed next agents. Multi-lane
      agents (broadcaster, lead, orchestrator) put each mention on its own line; single-target
      agents (intent router, debate con) mention exactly one.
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
    - The harness cannot complete parallel batch turns. "One message queues several lanes" is still
      a case (`expect.type: agent_instruction_batch`). "The join waits" is a case too: a single
      lane completes with `@collector` before the others, and the run goes `idle`. Only "the join
      runs after all lanes" is covered by llm-router tests (real router, fake backends), and
      `world.eval.md` says so.
    - Pattern cases (AR probe): intent-router routes a valid specialist, blocks `@unknown`
      (`unknown_mention_target`), and blocks a specialist routing back. Debate covers
      alternation, the judge stopping, and the turn-limit block. fsm covers a state token reaching
      its node and `[STATE=DONE]` ending the run.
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
  - runs one plain message, with no mentions, through `run` with fake backends, scripted from the
    pattern's happy path, to `done`. This covers the batch cases the eval cannot. The scripts live
    in `test/`, not in templates.
- **Hand-off visibility (`src/runner.ts`, user decision after AR):**
  - The decision is made only for the new message's phase (AR round 3): after `recover()` returns, a
    fresh tracker (phase outcome, last completed agent) is started, and `handle()` writes to it. At
    the end of `run`, once, never on an intermediate `idle` from an early parallel lane: if that
    phase has no `done`, `blocked` or stuck outcome, no fatal error, and at least one completed
    turn, it emits
    `output.notice('run ended without a final answer: the last reply, from @<agent>, started no further turn (or a join is waiting for a lane that never ran)')`.
    The run-wide `outcome` and the exit code are unchanged.
    The exit code stays 0. The CLI and chat print it on stderr; `serve` includes it in the reply
    text through its existing notice path.
  - `Output` gains an optional `working(agent, label)`, called once per turn at the top of
    `executeTurn` (inside the per-agent queue, after its stopping check; not in `runTurn`, and not in
    `attempt`, which retries a lost session) (label =
    provider plus the configured model, if any). The CLI and chat print `… @con (codex) is working`
    on stderr; `serve` leaves it out. Recovered saved answers do not call it, because no backend
    call is made.
  - No hand-off timer and no router change: the router returns `idle` at once when nothing is
    pending. The per-turn backend timeout is unchanged.
- **Per-turn wording (`src/prompt.ts`):** the closing line says "mention the target agent … and stop
  after that handoff", which discourages multi-lane handoffs. Change it to "mention each target
  agent at the start of its own line and stop after the handoff". This changes the per-turn text of
  every world but not the session prompt hash, so sessions continue; the living doc notes it.
- **Size tracking:** core is about 1140 lines against 1150 after phase 2. If it overruns, cut code
  or ask to raise the budget; never raise it silently.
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
- **Ctrl-C handling differs between a terminal and piped input.** Tests cover both deterministically
  with a fake `claude`: piped input by sending SIGINT to the spawned chat, and the terminal by
  running it in a pseudo-terminal and typing `\x03`: `script -q /dev/null <cmd…>` on macOS, and
  `script -qfc "<cmd>" /dev/null` on Linux (util-linux).
- **Silent stalls.** Superseded: the user chose to add the stall notice in this story (see
  Hand-off visibility, phase 2b).
- **Prompt semantics are only spot-checked live** (direct-handoff and multi-agent-fan-out).
- **One-way changes:** none. New files and commands only. The changed command-word rule affects
  only unquoted messages whose first word is a command or near one.

## Phased Tasks

### 1a. Probe: ten worlds against the skill

- [x] `src/templates/patterns.ts` (data for the ten patterns: agents, roles, scopes, nodes, edges,
      requires, turnLimit, parallel, stops, eval cases) and `src/init.ts` (renders world.json,
      prompts, world.eval.md and llm-router.json). For each pattern, run the eval script, the schema
      check and one plain message with fake backends. Record the result here before continuing.
      Decision rule: see Risks.

Probe result (SS, 2026-12-08): all ten generated worlds pass the skill's `world.schema.json` (ajv)
and `agent-world-eval.js` with every routing case passing, on the first generation. Each runs a
plain message to `done` with scripted fake backends, and the four parallel patterns run their
lanes as one batch with the join last. No pattern needed changes beyond the AR-adjusted table.

### 1b. Init tests

- [x] `test/init.test.ts`:
      - all ten pass `agent-world-eval.js` and the schema;
      - each runs one plain message to `done` with fake backends;
      - parallel patterns dispatch their lanes as one batch (fan-in: the two-line
        `@researcher`/`@analyst` message) and the join waits for every lane;
      - every pattern has a stopping agent whose prompt holds the stop token;
      - an existing `.agent-world/` or `llm-router.json` makes init write nothing; an unknown
        pattern lists the ids and exits 1; an empty kebab name becomes `world`;
      - router discovery writes the `AGENT_WORLD_ROUTER` path when set;
      - `serve` lists a generated world under its kebab-case id.
- [x] `src/prompt.ts` closing-line wording; `package.json` `size` script reports core and
      templates separately.

### 2. Chat and command words

- [x] `src/run-world.ts` `terminalOutput()`; `src/cli.ts` options-first parsing, command words,
      near-miss refusal, `chat`, `init`, `help`/`--help`.
- [x] `src/chat.ts` per decisions.
- [x] `test/helpers.ts`: `fakeClaudeBin` can hang an agent only once (a marker file), so a resumed
      turn completes.
- [x] `test/chat.test.ts`, spawning `cli.ts chat` with fake `claude` binaries:
      - piped: two messages, where the second continues the sessions and agents get only unseen
        messages;
      - `/help`; an unknown `/x` is not sent; `/reset` keeps sessions;
      - a blocked run and a lock held by another process each print a reason and the chat
        continues;
      - a bad `--world` exits 1 at startup; `chat extra words` is a usage error;
      - SIGINT during a hanging turn aborts the run, kills the CLI process and keeps the chat
        running, and the next message finishes the saved turn;
      - SIGINT at the prompt and end of input both exit 0; the lock file is absent between
        messages;
      - pseudo-terminal (SS: `test/fixtures/pty.py`, a Python `pty` relay, because macOS
        `script` refuses a pipe as stdin): Ctrl-C during a hanging turn returns to the
        prompt, and Ctrl-C at an empty prompt exits 0 with no lock left.
- [x] Command-word tests:
      - `server`, `chats`, `int` and `reset` are refused with the right hint, and no world is
        opened;
      - `--world x chat` runs chat;
      - unquoted `what is a monorepo` runs as a message;
      - `llm-router "serve me a plan"` runs as a message;
      - `help` and `--help` list serve, chat and init; `llm-router hello` runs as a message;
      - `serve --world a --world b --port 0` lists both models; `chat --port 1` is a usage error.
      These replace the existing test "serve followed by words is a message", an intended change
      from the REQ.

### 2b. Hand-off visibility

- [x] `src/runner.ts` stall notice and `working` calls; `terminalOutput()` prints `working`.
- [x] Tests:
      - a lane that mentions no one ends with the notice and exit 0 (runner);
      - `done`, `blocked`, error, interrupted (abort) and stuck runs do not get the notice;
      - in a parallel world, an early lane's dropped `@collector` followed by the last lane
        completing the join reaches `done` with no notice;
      - a saved answer recovers to `done`, then the new message's lane mentions no one, and the
        notice appears;
      - `serve`'s reply text contains the notice;
      - the CLI's stderr shows one `is working` line per turn, including a lost-session retry;
      - a recovered saved answer prints no `is working` line.

### 3. Docs

- [x] `.docs/llm-router.md`: "Chat" and "Creating a world" sections, and the command-word rule;
      `README.md` quick start using `init` and `chat`; a one-line superseded note on
      `req-llm-router-runner.md`'s "Editing worlds" non-goal; a note on `req-openai-endpoint.md`
      that the `serve`-followed-by-words rule is superseded.
- [x] E2E spec `.docs/tests/test-chat-and-init.md` (created with this plan).

SS notes: hand-off tests are in `test/handoff.test.ts`; the fake `claude` binary logs each call
(`calls.jsonl`) so chat tests check that a follow-up sends only unseen messages. Mutation checks:
removing the per-message phase reset fails the recovery test; removing the readline SIGINT
handler fails the terminal test.

## Validation

- `npm test`; `npm run size`.
- Live E2E: `.docs/tests/test-chat-and-init.md` (≤ 8 agent turns).

## Verification results

- TT (2026-12-08, `49f1817`): `npm test` passed 78/78 on three consecutive runs. `npm run size`: core 1058 (chat 57, cli 127, init 100), templates 199.
- CR: passed with no major findings. Fixes for its non-blocking findings are in `49f1817`, and the rerun passed. The second Ctrl-C (exit 130) was verified by reading the code, not by a test.
- ET live (Claude subscription, claude-opus-5-5), 8 agent turns:
  - Scenario 1: `init direct-handoff` wrote 5 files, with `world.id` `handoff-demo`, `workflow.type` `direct-handoff`, both agents on claude and an absolute router path. The eval reported PASS. A rerun exited 1 and file checksums were unchanged.
  - Scenario 2: a two-message chat in a pseudo-terminal. Each message ran `@sender` then `@receiver` to `== done ==`, and the second answer reworked the first plan as a budget trip. The session ids were the same after both messages. `/exit` exited 0 and left no lock.
  - Scenario 3: `init multi-agent-fan-out` plus one piped message. `@lead` ran, then `@security` and `@qa`, then `@collector`, ending at `== done ==` with exit 0.
