# Plan: agent-cli provider

REQ: [req-agent-cli-provider](../../../reqs/2026/12/08/req-agent-cli-provider.md)

Story Git base: `50ec74f` (end of story lighter-sessions); story docs start at `2148009`.

## Decisions

- **Adapter `src/adapters/agent-cli.ts`**, `createAgentCliAdapter({stateDir, env?})`. It follows the
  Claude adapter's shape and uses `startCli`, so timeouts, aborts, the output limit and
  process-group kills are shared.
- **Workspace:** `<world>/.llm-router/agent-cli/<agent id>/`.
  - Before every call, `AGENTS.md` is written there with the agent's current system prompt.
  - `SendInput` gains `id` (the agent id), which the runner passes. The adapter needs it to pick
    the workspace. A session's chat lives in that workspace's `.agent-world/chats/`.
- **Command:** `agent-cli --workspace <ws> --stream-off --tool-permission read --web-search false
  [--provider p] [--model m] (--new-chat | --chat-id <id>) -- <text>`.
  - The text is the last argument after `--`; agent-cli has no stdin mode.
  - A text over 100 000 bytes is `TURN_TOO_LARGE` before spawning. Linux limits one argument to
    128 KiB, and a spawn failure would otherwise show as `CLI_UNAVAILABLE`.
- **Output:**
  - On exit 0, the reply is stdout, trimmed. Empty stdout is `EMPTY_OUTPUT`.
  - On `--new-chat`, the session id is the `chat_id=<id>` line on stderr. A missing line is
    `INVALID_PROTOCOL`.
  - With `--chat-id`, a non-zero exit whose stderr contains `Missing chat session file` is
    `SessionLost`. Any other non-zero exit is `GENERATION_FAILED`.
  - stderr is otherwise discarded, as for the other CLIs.
  - The model label is the configured `model`, or `openai` (shown as `agent-cli/openai`).
  - A turn text containing a NUL byte is `INVALID_TURN_TEXT` before spawning (CR).
- **Environment:** `cliEnvironment(source, extra)`, where `extra` holds the selected LLM provider's
  key from llm-router's environment (`openai` → `OPENAI_API_KEY`, `anthropic` →
  `ANTHROPIC_API_KEY`, `google` → `GOOGLE_API_KEY`) and `AGENT_CLI_GLOBAL_SKILLS=false`.
  - The fixed value matters: agent-cli's workspace `.env` cannot override a variable that is
    already set.
  - A missing key is `AGENT_CLI_KEY_MISSING: <name>` before spawning.
  - Other `AGENT_CLI_*` variables are not passed.
- **Config:** providers are `claude`, `codex` and `agent-cli`. For `agent-cli`:
  - `model` is split on the first `/`, so an LLM model name may itself contain `/`.
  - `openai` alone or no model uses agent-cli's default model; `anthropic` and `google` need a
    model. AR found agent-cli has a default model for openai only.
  - The agent id must match `^[A-Za-z0-9_-]+$`, because it names the workspace folder.
  - Hints and errors that list providers name all three.
- **Key pre-check only:** agent-cli has no status command, so llm-router checks only that the key
  variable is set. A wrong key surfaces as that turn's `GENERATION_FAILED`.
- **Prompt:** agent-cli adds `AGENTS.md` after its own built-in prompt and rebuilds both every turn,
  so a prompt edit applies at once. The docs state the prompt rule per backend.

## Risks

- **agent-cli output shape is only read from source** (`--stream-off` writes `assistantText` to
  stdout; `chat_id=` goes to stderr). Probe 1a confirms it live before the adapter is built on it.
- **agent-cli has its own turn loop and a `final_answer` tool.** If a turn ends without plain
  assistant text, stdout may be empty. The probe checks it, and `EMPTY_OUTPUT` covers it.
- **Tools exist.**
  - File reads are confined to the workspace: `resolveReadableScopedPath` checks paths against the
    workspace plus `<ws>/.agent-world/skills`, with global skills off.
  - `web_fetch` is enabled and not blocked by `read` (AR B1). The user accepted it on 2026-12-09,
    and the docs state it.
- **History cost:** agent-cli resends the whole chat every turn and has no compaction. Cost grows
  with chat length, and an oversized chat fails until its `sessions.json` entry is removed. The
  docs state this.
- **Cost:** every agent-cli turn is an API call billed to the user's key. The user approved this.
  The E2E budget is small.
- **agent-cli writes `.env.example`** into a workspace without `.env`. That stays inside
  `.llm-router/agent-cli/<id>/` and is harmless.
- **One-way changes:** none. A new provider and a new folder inside `.llm-router/`.
  `sessions.json` keeps its shape.

## Phased Tasks

### 1a. Probe: agent-cli live contract

- [x] (Done 2026-12-09 with azure/gpt-6-luna instead, since the Google key returned 402; see Live
  results. Calls 1–2 stored no tool calls; each turn took a few seconds.) With `GOOGLE_API_KEY` and a scratch workspace holding `AGENTS.md` "Your codename is ALPHA.":
  - Call 1: `--new-chat --stream-off --tool-permission read --web-search false --provider google
    --model <a current Gemini model> "Say hello in five words."`
  - Call 2: change `AGENTS.md` to BRAVO, then `--chat-id <id> "What is your codename, and what did
    I ask first?"`
  - Call 3: `--chat-id does-not-exist`.
  - Record:
    - stdout and stderr shapes and exit codes;
    - whether the chat is remembered;
    - whether the prompt edit applies;
    - the missing-chat stderr text.
  - Also record:
    - from `messages.jsonl`, whether calls 1–2 used any tool;
    - how long the process takes to exit.
  - Budget: 3 calls. Decision rule: if stdout is not just the reply, or no `chat_id` line
    appears, stop and return to AR.

### 2. Adapter and wiring

- [x] `src/adapters/agent-cli.ts` per decisions; `SendInput.id`; the runner passes `id`.
- [x] `src/config.ts`: the `agent-cli` provider, its `model` and id checks, and the wording of the
      Ollama refusal. `src/init.ts`: the provider hint.
- [x] `src/run-world.ts`: the factory entry, using the state folder.
- [x] `src/state.ts`: expose the state folder for agent-cli workspaces.
- [x] Tests (`test/adapters.test.ts`, with a fake `agent-cli` script):
  - a new chat saves the `chat_id`, and a resume passes `--chat-id`;
  - `AGENTS.md` holds the current prompt;
  - the flags include `--tool-permission read`, `--web-search false` and the
    `--provider`/`--model` split;
  - the environment holds the selected provider's key, `AGENT_CLI_GLOBAL_SKILLS=false`, and no
    other provider's key or other `AGENT_CLI_*` variable;
  - a missing key is `AGENT_CLI_KEY_MISSING` and nothing is spawned;
  - an oversized text is `TURN_TOO_LARGE`; the text follows `--`;
  - a missing chat is `SessionLost`; a non-zero exit is `GENERATION_FAILED`;
  - no `chat_id` line is `INVALID_PROTOCOL`; empty stdout is `EMPTY_OUTPUT`;
  - a timeout kills the process.
- [x] Config tests:
  - accepted: `agent-cli` with `google/x` or `openai`, or with no model;
  - refused: `google` alone, `xai/x`, and an id such as `../x`.
- [x] Runner test with the real agent-cli adapter and a fake `agent-cli` binary. `test/helpers.ts`
      `runWorld` gains an `agent-cli` entry. A two-message run checks:
  - the workspace path and `AGENTS.md`;
  - that the `chat_id` is saved and resumed.

### 3. Docs

- [x] `.docs/llm-router.md`:
  - Configuration: `agent-cli`, the `model` form and `AGENT_CLI_BIN`.
  - Backends: the agent-cli entry, with:
    - its workspace, flags and the variables it gets;
    - read-only tools, plus `web_fetch`, which can GET any URL;
    - its cost.
  - Fix the "never reach them" key sentence and the text-only sentence.
  - State the prompt-edit rule per backend.
  - State the history cost, the oversized-chat recovery and process-list visibility.
- [x] `README.md` requirements; a one-line note on `req-lighter-sessions.md`'s provider list.

## Probe 1a result (2026-12-09, agent-cli 0.1.0, google/gemini-2.5-flash)

Blocked on billing. Every generation call returned Google `402 Payment Required`, because the
prepayment credits on the user's key are used up. No other provider key is in the environment.

Confirmed live:
- `chat_id=<id>` (for example `20261209T083309Z-57ebfb7e`) is the first stderr line, printed
  even when the turn then fails.
- A failed turn exits 1 with empty stdout.
- A missing chat exits 1 with `Missing chat session file: <ws>/.agent-world/chats/<id>/messages.jsonl`.
- The workspace gets `.agent-world/{chats,skills}` and `.env.example`, and nothing outside it.

Not confirmed live:
- stdout of a successful turn;
- recall across turns;
- whether a prompt edit applies;
- whether tools were used.

Decision: build on the source reading for these (AR round 1 confirmed that stdout is only
`assistantText`). The adapter is reversible. The unconfirmed points stay open for ET and VR until
the user provides a working key.

The adapter must save no session when a `--new-chat` turn fails: `chat_id` is printed before the
failure.

## Implementation

- Milestone `6b7de00`: adapter, wiring and tests. `npm test` passes 87/87, and core is 1086 lines,
  up from 1017.
- Docs: `.docs/llm-router.md`, `README.md`, and a superseded note on `req-lighter-sessions.md`.
- Probe 1a stays partly blocked (see above). Its unconfirmed points move to ET.
- Azure (user request, 2026-12-09, "Try azure OpenAI gpt-6-luna"): `azure/<deployment>` is accepted.
  agent-cli needs `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_RESOURCE_NAME` and
  `AZURE_OPENAI_DEPLOYMENT_NAME` (optional `AZURE_OPENAI_API_VERSION`); llm-router passes the first two
  and the version, and sets the deployment from the model name so one environment serves several
  deployments. `npm test` passes 89/89. CR (fresh reviewer) passed; its minor findings were fixed: the
  REQ non-goal no longer lists azure, an unset API version is tested, and the docs say to set
  `AZURE_OPENAI_API_VERSION` because agent-cli's fallback `2024-10-21-preview` may be rejected.
  Still unverified live.

## Live results (2026-12-09, agent-cli 0.1.0, azure/gpt-6-luna, API version 2024-10-21)

- Probe (direct agent-cli): exit 0, stdout is only the reply, `--chat-id` recalls the first turn,
  and an AGENTS.md edit applies on the next turn of the same chat. Azure refuses function tools with
  any `reasoning_effort` on chat completions (400), including agent-cli's `default`; only
  `--reasoning-effort none` works, so the adapter passes it for azure.
- ET scenario 1: both messages exit 0. The receiver's chat id is kept across the follow-up, its
  `messages.jsonl` holds both user turns, the follow-up answer is a budget trip, and the world's
  `.agent-world/` has no `chats/`.
- ET failure: `== done ==` never prints. Both runs end with "run ended without a final answer". The
  model writes its reply ending in `<world>pass</world>` and also calls llm-runtime's built-in
  `final_answer` tool with a reworded answer that drops the token. agent-cli prints the
  `final_answer` text and saves both versions to the chat. llm-router never sees the stop token, so
  any agent-cli agent that must finish a run (a receiver or judge) cannot. The fix belongs in
  agent-cli (print the reply text, or keep `final_answer` verbatim); reading agent-cli's chat file
  from llm-router would couple to its internal format.
- agent-cli prompt fix `08ac9d9` (in ../agent-cli; "the `answer` is shown as-is … keeping every
  marker"): in those runs no duplicate appeared (later contradicted, see below; reverted), and the
  models left the token out entirely.
  On the exact router turn the token appeared in 0/4 llm-router runs (2 azure, 2 ollama) and 1/6
  direct runs with an even stronger wording (not committed).
- Experiment (reverted): without agent-cli's `final_answer` instruction, gpt-6-luna wrote the reply
  text with `<world>pass</world>` in 3/3 runs and still called `final_answer` with a reworded copy
  without it; gemma4:e4b 1/3. The token survives in the reply text, not in `final_answer`, so a
  prompt cannot fix it; agent-cli must choose which text it prints. Decision is the user's (it
  changes agent-cli's contract for its other hosts).
- Ollama (user request, 2026-12-09): `ollama/<model>` added; no key, `OLLAMA_BASE_URL` passed,
  default `http://localhost:11434/v1`. gemma4:e4b: new chat, resume and recall work (13 s for two
  turns) but it ignored the AGENTS.md reply rule; llama3.2:3b fails with `max_iterations`. ET with
  the receiver on ollama/gemma4:e4b: both messages exit 0, chat resumed with both user turns, no
  world `chats/`, and the same missing-token ending. `npm test` passes 90/90.
- Run ending (user decision, 2026-12-09: "Fix agent-world-router.js"): agent-world-skill `fa46836`
  makes a reply from a terminal node (no outgoing edges) in an edge-enforced world complete the run
  when nothing else in the run is pending; a terminal reply mentioning a known agent stays
  `workflow_edge_blocked`. agent-world-skill tests 200/200 (2 updated, 3 added), llm-router 90/90.
  agent-cli `08ac9d9` and its comment fix `c036260` were reverted (`8df2147`, `7322f90`): VR found
  live-azure, written after 08ac9d9, still holding the reworded duplicate reply, so the prompt line
  had no proven benefit. agent-cli ends the story unchanged; the duplicate reply in agent-cli's chat
  history (extra tokens per turn) is left as an agent-cli issue.
- CR round 2 (fa46836 and later) blocked on a terminal lane hiding a sibling's routing error; fixed
  in eca0139 (also: several terminal lanes stay idle), docs narrowed (azure effort verified only on
  gpt-6-luna), stray `.env.example` removed. Re-review passed. Pre-existing, out of scope: a stop
  token from one parallel lane still completes the run over another lane's pending routing error.
- ET rerun (scenario 1, both messages, azure/gpt-6-luna and ollama/gemma4:e4b receivers): all 4 runs
  exit 0 with `== done ==` and no notice; receiver chat ids kept, `messages.jsonl` holds both user
  turns, AGENTS.md written, no world `chats/`. ET passed.

## CR results

- Round 1 passed. Minor findings were fixed:
  - NUL in the text is refused before spawning;
  - the fake's crash mode now prints `chat_id` on a failed new chat, as the probe showed, with a
    runner test that nothing is saved;
  - the plan's model label is corrected;
  - stale "text-only" and "subscriptions" wording in `cli.ts` and `runner.ts` is updated;
  - the workspace path is resolved.

## AR results

- Round 1 blocked:
  - **B1:** `web_fetch` is open to any URL under `read`. The text is corrected, and the user chose
    "Accept and document".
  - **B2:** `google` alone fails every turn. Fixed: only `openai` may omit a model.
- Round 1 suggestions adopted:
  - `--` before the text; `TURN_TOO_LARGE`; `AGENT_CLI_GLOBAL_SKILLS=false`;
  - the id check; the key pre-check; provider list cut to three;
  - a real-adapter runner test; a `messages.jsonl` live check;
  - the per-backend prompt rule, cost docs and stale hints.

## Validation

- `npm test`; `npm run size`.
- Live E2E: `.docs/tests/test-agent-cli-provider.md`.
