# Plan: lighter sessions

REQ: [req-lighter-sessions](../../../reqs/2026/12/08/req-lighter-sessions.md)

Story Git base: `4ddf794` (end of story chat-and-init).

Milestones: `2c42c10` implementation (phase 2): `npm test` 79/79, core 1017 lines (was 1059). A mutation that sends the whole context to continued sessions fails 3 tests, including the real-router host-action test.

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
- **Prompt and model:**
  - Claude: `--system-prompt-file` and `--model` are sent on every call, as today. A resumed
    session keeps its starting prompt anyway (ET probe).
  - Codex: `thread/resume` passes `model`, as today. The thread keeps its starting prompt (probe 1a).
  - The user chose "never restart" for both providers. The docs say to remove the agent's
    `sessions.json` entry to apply an edited prompt. No adapter changes.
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
- **A prompt edit silently has no effect** on either provider until the agent's session entry is
  removed. The user accepted this ("never restart, both"), and the living doc states it.
- **Codex model change on resume** works: probe 1a applied `gpt-6.1-terra` to a `gpt-6.2-sol`
  thread. Watch signal: `RESUME_FAILED` after a model change.
  - (Resolved: probe 1a's prompt decision went to the user, who chose "never restart".)
- **Downgrade:** after this story, the previous version reads the short records and sees changed
  prompts and models. It would start new sessions, so agents lose memory. This is local and
  single-user, so it is accepted and noted in the done note.
- **One-way changes:** removing Ollama is a breaking removal from the config contract. The user
  asked for it ("focus only codex and Claude code"; "If Ollama does not support, exclude
  Ollama"). `sessions.json` stays readable by the new version in both shapes.

## Phased Tasks

### 1a. Probe: prompt and model on resume

- [x] Live, in a scratch folder, through the real adapters:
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

Probe result (SS, 2026-12-08, codex-cli 0.174.0, 3 calls): **failed the pass rule.**
- `thread/resume` with `developerInstructions` "Your codename is BRAVO." and model `gpt-6.1-terra`:
  - The thread id was unchanged and the new model was applied.
  - The reply was "My codename is ALPHA. ZULU", so the new instructions were ignored.
  - The rollout holds one developer item, the original ALPHA one.
- `thread/fork` with the same `developerInstructions`:
  - It created a new thread id that kept the history ("you first asked me to say hello").
  - The reply was "I'm ALPHA … ZULU", so the new instructions were ignored here too.
- Conclusion:
  - A Codex thread keeps the instructions it started with, so only a new thread applies a changed
    prompt.
  - Model changes on resume work, so the model rule can go for Codex too.
  - Per the decision rule, the prompt-change criterion goes back to AR and to the user.

### 2. Lighter sessions and no Ollama

- [x] `src/state.ts`: short record, `loadSessions` keeps only `provider` and `sessionId`, and no
      `ollamaDir`, `seenKey` or `hash`.
- [x] `src/prompt.ts`: the "after own last message" selection.
- [x] `src/runner.ts`: drop the prompt-hash and model checks and the seen merge; keep the provider
      check and lost-session handling.
- [x] `src/config.ts`, `src/run-world.ts`: no Ollama. Delete `src/adapters/ollama.ts`.
- [x] `src/init.ts` hint and the header comments in `src/cli.ts`, `src/state.ts`, `src/prompt.ts`
      and `test/adapters.test.ts` without Ollama or seen keys (AR).
- [x] `test/helpers.ts` `makeWorld`: `cpSync` skips `.llm-router`, `agent-world-state.json` and
      `handoffs`. The working copy of `examples/debate` holds a real local run's state, and that
      state must not leak into tests (AR).
- [x] `examples/debate/llm-router.json`: judge on `claude`. `test/fixtures/fanout/llm-router.json`:
      `b` on `codex`.
- [x] Tests:
  - `test/prompt.test.ts`:
    - new session gets everything;
    - continued session gets the messages after its own last one, including the workflow step and
      the allowed next agents;
    - no own message means the whole context;
    - the routed-from message is always sent.
  - `test/runner.test.ts`:
    - the follow-up test is kept as is;
    - a changed prompt and model keep the session and send the new prompt and model, with no
      notice (one test; the fake backend records both, and Codex applying only the model is a
      backend fact documented from probe 1a);
    - another backend failure keeps the session (the kept half of the old model test);
    - in the host-action test, where pro speaks twice in one run with the real router, pro's second
      call excludes "Question one" and its own earlier message (AR);
    - a provider change starts a new session with a notice;
    - a previous-version `sessions.json` (with `seen`, `promptHash`, `model`) is reused and
      rewritten in the short shape;
    - the lost-session and backend-failure tests are kept.
  - `test/adapters.test.ts`: drop the Ollama test.
  - A config test: `ollama` is refused, naming the agent.
  - Helpers, server and handoff tests: no `ollama` adapter key.
  - These replace the "changed system prompt starts a new session" and "changed model starts a new
    session" tests, an intended change from the REQ.

### 3. Docs

- [x] `.docs/llm-router.md`:
  - Configuration: no Ollama.
  - Backends: drop the Ollama entry. Codex gets the system prompt only when a thread starts, and
    resume carries the model.
  - Sessions and memory: the new rules, the provider-change notice, and the parallel caveat.
    A Codex agent keeps its starting prompt; remove its `sessions.json` entry to apply an edit,
    between runs only, because a running run rewrites the file (AR round 2).
  - Recovery and state: no `ollama/`, short `sessions.json`.
  - The opening line and the tested versions.
- [x] `README.md` requirements without Ollama; `package.json` description.
- [x] One-line superseded notes on `req-llm-router-runner.md` for the three superseded criteria.

AR (independent, round 1): passed with no blocking flaws. Its suggestions are adopted above:
- the caveat restated, adding agent scope with several nodes;
- `makeWorld` filter, ZULU removal check, Codex model watch signal, missed Ollama references;
- host-action real-router check, the slice simplification, the merged prompt and model test.

AR round 2 (after the failed probe and the user's "never restart"): passed. Stale text is fixed;
the between-runs clause and the upgrade note for the done note are adopted.

## Validation

- `npm test`; `npm run size` (core must be ≤ 1059 lines; expected to shrink).
- Live E2E: `.docs/tests/test-lighter-sessions.md`.

## Verification results

- TT: `npm test` passed 79/79 on two consecutive runs (`71eec91`). Core is 1017 lines.
- CR (independent): passed with no major findings. The fixes are in `71eec91`, and the CR rerun
  passed.
- ET live (claude-sonnet-5-5, claude-opus-5-5, gpt-6.2-sol), 9 agent turns plus 2 probe calls:
  - Scenario 1 **passed**. The follow-up reused all three session ids, and `sessions.json` holds
    only `provider` and `sessionId`. Each resumed turn's debug text said "New messages since your
    last turn". No turn held the first question. pro got only `human`, con only `pro`, and judge
    `human`, `pro` and `con`.
  - Scenario 2 **failed**. After "Always start your reply with the word BRAVO." was appended to
    `prompts/pro.md`, the session id was unchanged and no notice was printed. The router passed the
    new prompt (the turn's `systemPrompt` contains BRAVO), but pro's reply did not start with
    BRAVO.
  - Direct probe (Claude Code 2.1.332, 2 calls): a session was started with "Your codename is
    ALPHA. End every reply with the word ZULU." It was resumed with `--system-prompt-file` "Your
    codename is BRAVO." and answered "My codename is ALPHA. ZULU". **Claude Code keeps the system
    prompt the session started with, like Codex.**
  - Consequences:
    - The REQ criterion "a changed system prompt takes effect in the same session for Claude
      agents" does not hold.
    - The living doc's matching sentence is wrong.
    - The user's "never restart" choice was made believing Claude applies edits, so the decision
      went back to the user, who chose "Never restart, both". The REQ, this plan, the E2E spec and
      the living doc are updated, and scenario 2's expectation now matches what was observed.
      No code changes.
- VR round 1 found the Claude half of "a changed model takes effect" unverified live. Probe
  (Claude Code 2.1.332, 2 calls): a session started with `--model sonnet` (reply model
  `claude-sonnet-5-5`) was resumed with `--model opus`. It kept the same session id and the reply
  model was `claude-opus-5-5`, so a model change applies on resume.
  A superseded note was added to `.docs/tests/test-openai-endpoint.md` (its judge expectation).
