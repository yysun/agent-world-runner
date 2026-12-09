# Done: lighter-sessions

## Summary

Claude Code and Codex now own each agent's session, history and memory. llm-router keeps only the
provider and session id per agent.

- **`sessions.json`** is `{provider, sessionId}` per agent. Files from the previous version are
  read, their extra fields are dropped on the next write, and records without a session id are
  ignored.
- **A continued turn** gets the router's scoped context after the agent's own last message. When
  the agent has no message in the context, it gets all of it. The message that routed the turn is
  always included. No list of seen messages is stored.
- **Prompt, model and provider changes:**
  - A changed model applies in the same session. This was verified live for both providers.
  - A session keeps the system prompt it started with, on both CLIs, as shown by live probes. You
    chose "never restart, both": a prompt edit starts no new session. To apply it, remove the
    agent's `sessions.json` entry between runs.
  - Only a provider change starts a new session, with a notice.
- **Ollama** is removed. A config that names it is refused, with an error that names the agent.
  `examples/debate`'s judge now runs on Claude.
- **Core code:** 1017 lines, down from 1059.

Commits:
- `0619aab`, `4859c39`: REQ, AP, probe 1a and AR.
- `2c42c10`: implementation.
- `4b12579`: docs.
- `71eec91`: CR fixes.
- `d99234d`, `a718602`, `81668ba`: ET record, the user's decision, and the model probe.
- The delivery commit.

```mermaid
flowchart LR
  I[router instruction<br/>scoped context, this run] --> R{session record<br/>for this provider?}
  R -->|no| F[new session:<br/>whole context + system prompt]
  R -->|yes| C[resume by id:<br/>context after own last message<br/>+ routed-from, current model]
  F --> B[(Claude Code / Codex<br/>own history, memory, prompt, cache)]
  C --> B
  B --> S[save provider + sessionId]
```

## Verification

- `npm test` passed 80/80. `npm run size`: core 1017 lines.
- Live ET, 9 turns:
  - A follow-up reused all three sessions (2 Claude, 1 Codex), and each resumed turn got only the
    new messages.
  - A prompt edit kept the session.
- Live probes:
  - Codex resume and fork ignore new instructions, and Codex resume applies a new model.
  - Claude Code resume ignores a changed system prompt and applies a changed model.
- AR passed twice and CR passed twice, both by independent reviewers. Details are in the plan's
  Verification results.

## Notes

- **Correction:** I had said Claude Code would pick up prompt edits. The live probe showed it keeps
  the starting prompt, like Codex. You then chose "never restart" for both CLIs.
- **Upgrade:** a Codex or Claude agent whose prompt was edited under the previous version, with no
  run since, now keeps its old session instead of restarting.
- **Downgrade:** the previous version reads the short records as changed prompts and models, so it
  starts new sessions and agents lose their memory.
- **Duplicates:** messages may be sent twice in a few cases: a crash between saving the session and
  saving the answer, the same agent twice in one parallel batch, or global scope trimming the
  agent's own message. Nothing is lost.
- **Custom DAGs:** a message from a parallel lane posted while an agent is replying is not sent to
  that agent's next turn in the same run, unless it is the message that routed that turn. The same
  goes for an older required-node message when one agent owns several nodes in agent scope. The ten
  generated patterns avoid both, and the living doc says so.
- **Prompt cache:** resumed sessions keep the backend's prompt cache. The stateless probe
  (`.docs/probes/stateless-turns-2026-12-08.md`) measured 14.3k of 22.7k input tokens read from
  cache with sessions, and almost none without.

## VR result

### Round 1

> ## VR report: lighter-sessions (base `4ddf794`, HEAD `a718602`)
>
> **Result:** 12 of 13 acceptance criteria are complete. One is incomplete: Claude Code applying a changed model on resume has never been checked live.
>
> I updated the checkboxes in `/Users/esun/Documents/Projects/llm-router/.docs/reqs/2026/12/08/req-lighter-sessions.md`: 12 are checked and the model criterion is unchecked. I changed nothing else and made no commits.
>
> ### What I ran
> - `npm test`: 80/80 passed at HEAD. The plan records 79 because `a718602` added the "removing an agent's sessions.json entry…" test after TT and CR ran. I read that test and it is sound.
> - `npm run size`: core is 1017 lines, under the 1059 limit. `package.json` changed only its description, so there are no new dependencies.
> - **Two mutation tests** in a temp copy made with `git archive`:
>   - Making `prompt.ts` always send the whole context fails 3 tests: two prompt tests and the real-router host-action test.
>   - Restarting the session on a model change fails "a changed system prompt and model keep the session…".
> - **CLI probe with an `ollama` agent**, with fake binaries (`/private/tmp/claude-1227099725/s/792996557660/scratchpad/vr/ollama-cli.ts`):
>   - A plain run, `serve` and `chat` all exit 1 with `agent "con": provider "ollama" is no longer supported; use claude or codex`.
>   - Nothing was created: no `.llm-router/` and no router state.
> - **Re-ran `probe/p1.ts`** (fake backend):
>   - A sessions.json from the previous version is reused: pro kept `p1`, and the bad record (a numeric id) was dropped.
>   - The old Ollama judge record leads to `@judge backend changed`.
>   - The file is rewritten with only `provider` and `sessionId`, and `ollama/j1.json` is left untouched.
> - Compared test names between base and HEAD. The only changes are the intended replacements and additions. `chat`/`init` tests are unchanged, and `server`/`handoff` tests changed only to drop the `ollama` adapter key.
>
> ### Per criterion
> 1. **sessions.json shape, older files still work: complete.**
>    - Code: `src/state.ts:58-66` reads only the two fields.
>    - Test: "sessions.json from the previous version is reused and rewritten…" (`test/runner.test.ts:217`).
>    - Live: `et2/s1.json`, `et2/s2.json` and the final `debate/.llm-router/sessions.json` hold only `provider` and `sessionId`.
> 2. **First turn starts a session; later turns continue it: complete.**
>    - Code: `src/runner.ts:88-99`.
>    - Tests: runner "a follow-up continues the same sessions…" (:31), chat.test "chat runs piped messages…" (:37), server.test "…keeps sessions" (:100).
>    - Live: the same three ids in s1, s2 and the final file. The `m2.err` debug lines show `session=3d900147…`, `01a258e0…`, `78535ee5…`.
> 3. **Only messages after the agent's own last one: complete.**
>    - Code: `src/prompt.ts:13-16`; the workflow step and allowed next agents are always in the header.
>    - Tests: three in `test/prompt.test.ts`, plus the host-action check at `runner.test.ts:55-57`. The mutation above confirms these tests catch a regression.
>    - Live: in `m2.err`, pro got only message_0005, con only message_0006, and judge got 0005–0007. No turn holds the first question or the agent's own earlier reply.
> 4. **A changed model takes effect, both providers: INCOMPLETE.**
>    - Codex has live proof: probe 1a applied `gpt-6.1-terra` on resume.
>    - Claude has only code and a fake-backend test: `claude.ts:50` sends `--model` with `--resume`, and test :165 shows the router passes the new model. No live run has resumed a Claude session with a different model.
>    - That gap now matters. The probe transcript (`~/.claude/projects/…claude-resume-8xWdtM/47a22f9c….jsonl`) shows Claude Code 2.1.332 saves the request "shape" (the system prompt) and reuses it on resume (same `shapeHash`). That is how it keeps the old prompt, so it may also keep the old model.
>    - Missing: a 2-call live probe, like `probe/claude-resume.ts`. Start with `model: sonnet`, resume with `model: opus`, and check `message.model` / `requestedModel`. Until then, the living-doc sentence at `.docs/llm-router.md:178` is unverified for Claude.
> 5. **A session keeps its starting prompt, both providers: complete.**
>    - Codex: probe 1a in the plan. Claude: the ET direct probe plus the stored-shape evidence above.
>    - Tests: :165 (no notice, same session) and :184 (removing the entry starts a new session with the new prompt).
>    - Docs: `.docs/llm-router.md:153-155` and `:180-183` give the removal rule, between runs only.
> 6. **Provider change starts a new session with a notice: complete.** `runner.ts:89`; test :201; the p1 probe output.
> 7. **Lost session: complete, unchanged.** `runner.ts:100-104`, `claude.ts:68`, `codex.ts:73`; test "a lost session restarts…" (:154); other failures keep the session (test :201).
> 8. **Backends save sessions as before: complete.**
>    - Neither adapter changed since base.
>    - Claude has no `--no-session-persistence` flag; Codex uses `ephemeral: false` (`codex.ts:75`).
>    - The ET Claude transcripts `3d900147…` and `78535ee5…` exist and were resumed live.
> 9. **Providers limited to claude/codex, Ollama removed: complete.**
>    - `config.ts:6,11,29`.
>    - `src/adapters/ollama.ts`, `baseUrl` and `ollamaDir` are gone from `src/`.
>    - Test :235 and my CLI probe; p1 shows an existing `ollama/` folder is left untouched.
> 10. **`examples/debate` on Claude and Codex only: complete.** `examples/debate/llm-router.json` (judge is `claude`); the ET copy ran it.
> 11. **Everything else unchanged: complete.** 80/80 tests pass, and the test-name diff shows only the intended replacements.
> 12. **Live follow-up: complete.**
>     - `m1.out:42` and `m2.out:42` show `== done ==` with labels for both claude and codex.
>     - The session ids are unchanged, and the debug text says "New messages since your last turn".
> 13. **Live prompt change: complete.**
>     - `debate/.agent-world/prompts/pro.md` ends with the BRAVO line, and turn_0007's `systemPrompt` contains BRAVO (handoff response `result-20261209T033803063Z-80957-1-llm-router.json`).
>     - pro's id stays `3d900147…`, and `m3.err` holds only "is working" lines, no notice.
>
> ### Plan tasks, superseded notes, docs
> - **Plan tasks:** every Phased Task (1a, 2, 3) is checked and has evidence in the diff and the tests.
> - **Superseded notes:** present in `.docs/reqs/2026/12/08/req-llm-router-runner.md` (Problem bullet, Ollama, session-change and "not already received" criteria, live acceptance) and `.docs/tests/test-llm-router-runner.md`.
> - **Living docs:** `.docs/llm-router.md`, `README.md` and `package.json` match the code, including the prompt-keeping rule and the removal instruction. The one exception is the Claude half of `:178`, as noted under criterion 4.
>
> ### Not blocking (outside the REQ's criteria)
> - `.docs/tests/test-openai-endpoint.md` still expects `@judge (ollama)` and has no superseded note, so following that live spec now would fail. The REQ doesn't name this file.
> - `/Users/esun/Documents/Projects/llm-router/.env.example` is untracked and mentions `ollama`. Its `AGENT_CLI_*` settings appear to belong to a different tool; I didn't touch it.
>
> VR incomplete: live probe needed that a changed `--model` applies to a resumed Claude Code session (the Claude half of "A changed model takes effect … for both providers"; Codex is proven by probe 1a)

### Round 2 (final)

> ## VR rerun: criterion 4 (a changed model takes effect, both providers)
>
> **Result:** criterion 4 is now complete, so all 13 acceptance criteria are checked.
>
> The only file I changed is `/Users/esun/Documents/Projects/llm-router/.docs/reqs/2026/12/08/req-lighter-sessions.md`, where I checked criterion 4's box. That edit is not committed. HEAD is `81668ba`, which had already committed my round-1 checkbox state.
>
> ### Evidence for criterion 4
> - **Codex:** probe 1a, already in the plan. `thread/resume` applied `gpt-6.1-terra` to a `gpt-6.2-sol` thread and kept the thread id.
> - **Claude (new):** the probe at `/private/tmp/claude-1227099725/s/792996557660/scratchpad/probe/claude-model.ts` runs the real adapter. The second call passes the session id, which makes the adapter use `--resume` (`src/adapters/claude.ts:50`).
> - **Claude transcript:** I checked it myself, `~/.claude/projects/-private-var-folders-nd-nc0dhmfs7r5gnrb23bg-f6yj4k83kd-T-claude-model-3tzW9M/77697fe4-53d1-45d0-9a1e-6c098e1c1d78.jsonl`.
>   - Turn 1, "Say hello…": the request, the requested model and the reply model are all `claude-sonnet-5-5`.
>   - Turn 2, "Say goodbye…": all three are `claude-opus-5-5`.
>   - Both turns have session id `77697fe4-53d1-45d0-9a1e-6c098e1c1d78`, so the session was resumed and the new model was used.
> - **Router side:** unchanged and still passing. Test "a changed system prompt and model keep the session and are sent on the next turn" (`test/runner.test.ts:165`) covers it, and the round-1 mutation showed that test catches a model-triggered restart.
>
> ### Anything this touches
> - **Living doc:** `.docs/llm-router.md:178` ("A changed model applies on the next turn in the same session") is now backed by live evidence for both providers.
> - **Plan:** the Verification results record the probe.
> - **Endpoint spec:** `.docs/tests/test-openai-endpoint.md` now has a superseded note saying the judge runs on Claude, which closes my earlier non-blocking finding. Its line "Uses … local Ollama" is still there, but the note above it covers that.
> - **Tests:** `npm test` still passes 80/80 at HEAD.
> - **Other criteria:** 1–3 and 5–13 are unchanged from round 1 and stay checked.
>
> VR passed: all acceptance criteria complete
