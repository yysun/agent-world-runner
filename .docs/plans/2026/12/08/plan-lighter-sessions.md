# Plan: lighter sessions

REQ: [req-lighter-sessions](../../../reqs/2026/12/08/req-lighter-sessions.md)

Story Git base: `4ddf794` (end of story chat-and-init).

## Decisions

- **Session record:** `{provider, sessionId}` per agent in `sessions.json`.
  - `loadSessions` keeps only those two fields from each record, so a file from the previous
    version still works. Records without a string `sessionId` are dropped (AR).
  - `saveSessions` writes the short shape.
- **Messages for a continued turn:** `prompt.ts` `turnText(instruction, {fresh, isOwn})`.
  - **Implementation (AR):** `context.slice(fresh ? 0 : lastOwnIndex + 1)`, by array index, plus
    routedFrom.
  - **New session:** the whole scoped context.
  - **Continued session:** the context messages after the agent's own last message in the context.
    If the agent has no message in the context, it gets the whole context.
  - The routed-from message is always added.
  - **Why this works:** the router's context covers only the current run. Its `agent` scope keeps
    the agent's own messages and the messages addressed to it, and `global` keeps all of them,
    capped at `contextLimit`. So "after my last message" is exactly what the session has not seen
    in this run, and on the agent's first turn of a run everything in the context is new.
  - **What goes:** `seenKey`, `hash`, `seen` and `seenLimit`.
- **Prompt and model:** they are sent on every call.
  - Claude: `--system-prompt-file` and `--model`, as today.
  - Codex: `thread/resume` gets `developerInstructions` as well as `model`. Both are documented
    `ThreadResumeParams` fields in codex-cli 0.174.0, from `generate-json-schema`.
  - The runner drops the prompt-hash and model checks. A provider change still starts a new session
    with the notice `@<id> backend changed; starting a new session`.
- **Lost session:** unchanged.
- **Ollama:**
  - `config.ts` providers become `claude` and `codex`. An `ollama` entry gets the error
    `agent "<id>": provider "ollama" is no longer supported; use claude or codex`.
  - Remove `src/adapters/ollama.ts`, `baseUrl`, `state.ollamaDir`, and the factory entry in
    `run-world.ts`.
  - The test fixtures' and `examples/debate`'s Ollama agents move to `claude` or `codex`.

## Risks

- **Where the new rule misses messages that the seen-keys list would have sent** (accepted and
  documented in the living doc's Sessions section):
  - **Parallel worlds:** another lane posts a message while this agent is writing its reply. The
    agent speaks again in the same run, but not because of that message. Its next turn misses that
    message.
  - **Agent scope, one agent owning several nodes:** a required node's message older than the
    agent's own last message is dropped.
  - AR checked the ten templates and found no loss case. Fan-in's analyst runs a second time, but
    only because a message posted after its reply asked for it. Exposure is limited to custom DAGs.
- **`global` scope where the agent's own last message falls outside `contextLimit`** (default 18).
  The whole capped context is resent, so a few messages arrive twice. They are duplicates, not
  losses. Accepted.
- **Codex `developerInstructions` on resume may add to the thread's instructions instead of
  replacing them.** If so, a removed rule would linger and every resume would add another copy.
  Probe 1a settles this.
- **Codex may refuse a changed model on resume.** Before, a model change started a new session.
  Now the error would be `RESUME_FAILED` on every run until `sessions.json` is edited. Probe 1a
  records `thread.model` after the change. Watch signal: `RESUME_FAILED` after a model change.
  - Decision rule: if the new prompt is not applied, stop and return to AR. The options there are
    a new Codex thread when the prompt changes, or the prompt in the turn text.
- **Downgrade:** after this story, the previous version reads the short records and sees changed
  prompts and models. It would start new sessions, so agents lose memory. This is local and
  single-user, so it is accepted and noted in the done note.
- **One-way changes:** removing Ollama is a breaking removal from the config contract. The user
  asked for it ("focus only codex and Claude code"; "If Ollama does not support, exclude
  Ollama"). `sessions.json` stays readable by the new version in both shapes.

## Phased Tasks

### 1a. Probe: prompt and model on resume

- [ ] Live, in a scratch folder, through the real adapters:
  - Codex:
    - Start a thread with the instruction "Your codename is ALPHA. End every reply with ZULU."
    - Resume it with `developerInstructions` "Your codename is BRAVO." and a different `model`, then
      ask for the codename.
    - Record `thread.model`, and count the developer-instruction items in the rollout `.jsonl`.
  - Claude (optional, AR): `--system-prompt-file` is already sent on every call and is not
    stored in the transcript.
  - Record the result here. Pass:
    - the answer is BRAVO, with no ZULU;
    - the thread id is unchanged;
    - the new model is applied.

    Budget: 3 calls.

### 2. Lighter sessions and no Ollama

- [ ] `src/state.ts`: short record, `loadSessions` keeps only `provider` and `sessionId`, and no
      `ollamaDir`, `seenKey` or `hash`.
- [ ] `src/prompt.ts`: the "after own last message" selection.
- [ ] `src/runner.ts`: drop the prompt-hash and model checks and the seen merge; keep the provider
      check and lost-session handling.
- [ ] `src/adapters/codex.ts`: `developerInstructions` on resume.
- [ ] `src/config.ts`, `src/run-world.ts`: no Ollama. Delete `src/adapters/ollama.ts`.
- [ ] `src/init.ts` hint and the header comments in `src/cli.ts`, `src/state.ts`, `src/prompt.ts`
      and `test/adapters.test.ts` without Ollama or seen keys (AR).
- [ ] `test/helpers.ts` `makeWorld`: `cpSync` skips `.llm-router`, `agent-world-state.json` and
      `handoffs`. The working copy of `examples/debate` holds a real local run's state, and that
      state must not leak into tests (AR).
- [ ] `examples/debate/llm-router.json`: judge on `claude`. `test/fixtures/fanout/llm-router.json`:
      `b` on `codex`.
- [ ] Tests:
  - `test/prompt.test.ts`:
    - new session gets everything;
    - continued session gets the messages after its own last one, including the workflow step and
      the allowed next agents;
    - no own message means the whole context;
    - the routed-from message is always sent.
  - `test/runner.test.ts`:
    - the follow-up test is kept as is;
    - a changed prompt and model keep the session and send the new prompt and model, with no
      notice (one test);
    - another backend failure keeps the session (the kept half of the old model test);
    - in the host-action test, where pro speaks twice in one run with the real router, pro's second
      call excludes "Question one" and its own earlier message (AR);
    - a provider change starts a new session with a notice;
    - a previous-version `sessions.json` (with `seen`, `promptHash`, `model`) is reused and
      rewritten in the short shape;
    - the lost-session and backend-failure tests are kept.
  - `test/adapters.test.ts`: drop the Ollama test; the fake `codex` checks that resume carries
    `developerInstructions` and `model`.
  - A config test: `ollama` is refused, naming the agent.
  - Helpers, server and handoff tests: no `ollama` adapter key.
  - These replace the "changed system prompt starts a new session" and "changed model starts a new
    session" tests, an intended change from the REQ.

### 3. Docs

- [ ] `.docs/llm-router.md`:
  - Configuration: no Ollama.
  - Backends: drop the Ollama entry; Codex resume carries prompt and model.
  - Sessions and memory: the new rules, the provider-change notice, and the parallel caveat.
  - Recovery and state: no `ollama/`, short `sessions.json`.
  - The opening line and the tested versions.
- [ ] `README.md` requirements without Ollama; `package.json` description.
- [ ] One-line superseded notes on `req-llm-router-runner.md` for the three superseded criteria.

AR (independent, round 1): passed with no blocking flaws. Its suggestions are adopted above:
- the caveat restated, adding agent scope with several nodes;
- `makeWorld` filter, ZULU removal check, Codex model watch signal, missed Ollama references;
- host-action real-router check, the slice simplification, the merged prompt and model test.

## Validation

- `npm test`; `npm run size` (core must be ≤ 1059 lines; expected to shrink).
- Live E2E: `.docs/tests/test-lighter-sessions.md`.
