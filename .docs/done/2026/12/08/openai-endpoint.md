# Done: openai-endpoint

## Summary

`llm-router serve --world <dir> [--world <dir> …] [--port <n>]` serves worlds to chat UIs as an
OpenAI-compatible endpoint on 127.0.0.1 (`GET /v1/models`, `POST /v1/chat/completions`, streaming and
non-streaming). Each world is a model; each agent message arrives labelled `**@agent** · provider/model`.
Only the last user message is sent, because agents keep their own memory. The server and the command
line share one run path (`src/run-world.ts`), so sessions, recovery, host-action denial and the run
lock behave the same. Requests to one world are queued; a world held by a command-line run gets 409;
a client disconnect aborts only its run. Host and content-type checks keep web pages out, and an
optional `LLM_ROUTER_API_KEY` keeps other local processes out.

Commits: `2bc6af4`, `fe712c3` (REQ/AP/AR), `7efa7d7` (implementation), `f196327` (CR fixes),
`d5d2e51` (evidence), `5f0a71d` (lock test), plus the delivery commit.

```mermaid
flowchart LR
  UI[Chat UI] -->|POST /v1/chat/completions| G{Host, key, route,\ncontent type, body}
  G -->|4xx OpenAI error| UI
  G --> L{lock held by\nanother process?}
  L -->|409| UI
  L --> Q[world queue]
  Q -->|aborted while queued: skip| X[nothing posted]
  Q --> O[openWorld: lock + run]
  O -->|agent messages, notices| S[SSE chunks or one completion]
  S --> UI
  UI -.disconnect.-> A[abort this run;\nsaved turn resumes next request]
```

## Verification

- TT: `npm test` 44/44; `npm run size` 831 lines (server 134; budgets 200 / 870).
- ET (live, 6 agent turns, Claude Sonnet 5.5 / Codex gpt-6.2-sol / Ollama gemma4:e4b): models list;
  streamed debate in 27 s with all three labelled agents, stop chunk and `[DONE]`; non-streaming
  follow-up with UI-style history reused all three sessions; SIGTERM shut down cleanly.
- CR: two rounds, passed (no major findings); round-1 findings fixed in `f196327`.
- Mutation checks: removing the world queue, the disconnect abort, or disconnect isolation each fails
  a test; deleting the lock on an open failure or probing the server's own pid fails the lock test.

## Notes

- E2E scenario 3 (Open WebUI) was not run; it needs the user's approval to download Open WebUI. No
  real chat UI has been tried against the endpoint yet.
- The real two-process lock race is covered by a same-path test (the server's own pid in the lock),
  not reproduced; arrival order of queued requests rests on code reading and a throwaway check.
- (Superseded by the command-word rule in chat-and-init.) `llm-router serve` followed by nothing or an option is now the subcommand; `serve me a plan` is
  still a message.
- Superseded in part: `req-llm-router-runner.md`'s "no network listener" constraint and its
  "OpenAI-compatible endpoint" non-goal (notes added there).

## Final VR result

## VR report, round 2: story `openai-endpoint` (base fc3fe51, HEAD 5f0a71d)

All 12 acceptance criteria are complete, and the swapped test from round 1 is now a real test in the repo. The new commit 5f0a71d changes only `test/server.test.ts` (12 lines added), the plan note, one line of the living doc, and the REQ checkboxes. No `src/` or `package.json` changes. The working tree is clean and I edited nothing this round: all 12 boxes in `/Users/esun/Documents/Projects/llm-router/.docs/reqs/2026/12/08/req-openai-endpoint.md` are checked, none unchecked, and the REQ diff since d5d2e51 is checkbox changes only.

**Commands I ran (fake backends only, nothing outside 127.0.0.1):**
- `npm test` at 5f0a71d: 44/44 passed.
- `npm run size`: 831 lines in total; `src/server.ts` is 134.
- A mutation check on throwaway copies of the repo in `/private/tmp/claude-1227099725/s/792996557660/scratchpad/vr/mut2/`, running only the lock test:
  - **M1:** the server deletes the lock file when it fails to open the world. The test fails ("lock file content unchanged").
  - **M3:** the pre-queue lock check stops ignoring the server's own pid. The test fails (got 409, expected 200).
  - **M0:** an unchanged copy passes.
  - So the new test does catch the dangerous regression: a server request deleting a command-line run's lock.

### Criterion 7 and the swapped test, reassessed
The new block in `server.test.ts` is inside "a world locked by another process is refused with 409; a failure to open it while queued is reported in the reply". For both non-stream and stream mode it writes the server's own pid into the lock. The pre-queue check ignores that pid, so the request is queued; the real lock acquisition then refuses it with `LockError`. The test checks:
- status 200;
- "> error: another llm-router run (pid N) is using this world" in the reply text;
- `[DONE]` at the end in stream mode;
- the lock file content is unchanged;
- the backend was never called.

That runs the same code a real command-line run would hit by grabbing the world while a request waits: lock acquisition fails, `openWorld` throws at `server.ts:103-105`, and the error becomes reply text.

The only difference from a real collision is whose live pid is in the lock. The real two-process race (winning the tiny gap between one request releasing the lock and the next taking it) cannot be entered deterministically and was not reproduced.

The plan note now describes the test as written, and the earlier swap is resolved by a real test rather than needing your approval. The `llm-router.json`-broken-while-queued check is still there too.

### Acceptance criteria (all complete)
1. **Loopback only, no address option.** `server.ts:122` always listens on 127.0.0.1, and the `serve` parser in `src/cli.ts` rejects other options. Tests: "serve lists worlds as models, listens on loopback only…" and "a bad serve option prints usage". Live `serve.log` shows `127.0.0.1:8787`.
2. **One model per world by id; duplicates refused.** `server.ts:54-60` and `:70-72`, the first server test, and live `models.json`.
3. **Streaming SSE, each agent message as it completes, labelled, then `[DONE]`.** `server.ts:88-98` and `:113`, and the test "a streaming reply sends a role chunk…". Live `stream1.txt` has `@pro` claude, `@con` codex and `@judge` ollama in order with one shared id. A keep-alive comment between `@con` and `@judge` shows messages go out as they complete.
4. **Non-streaming `chat.completion`.** `server.ts:114-116`, the non-streaming test, and live `reply2.json`.
5. **Last user message only; array text parts joined.** `server.ts:43-50` and the follow-up assertions in the non-streaming test.
6. **Same behaviour as the command line.** Both use `openWorld` in `src/run-world.ts`. Host-action denial comes from the shared runner (`runner.ts:36-40`) rather than a server-specific test. Tests: "blocked runs and backend errors are reported in the reply text with status 200" (both modes, ends with `[DONE]`) and the CLI spawn test.
7. **One at a time in arrival order; 409; lock taken while queued shown as reply text.**
   - One at a time: the test "requests to one world run one at a time".
   - Arrival order: no repo test checks it. My round-1 throwaway check B sent three requests 30 ms apart and they ran in order. Code reading agrees: `world.queue` is a first-in-first-out chain.
   - 409 and lock taken while queued: the lock test, including the new block.
8. **Disconnect stops the run as an interrupt does.** Tests "a client disconnect aborts only its run…" and "a request cancelled while queued never reaches the router".
9. **Host and content-type guard.** The test "requests are checked for host, API key, route…". My round-1 check C showed `[::1]` passes the Host check and `[::1]` with a wrong port gets 403.
10. **401 when an API key is set.** Same test.
11. **OpenAI error shape before a run.** Same test: unknown model 404, malformed JSON 400, no user text 400, last message not from the user 400.
12. **Live run.** Done on f196327; nothing in `src/` has changed since. Models list, streamed reply with all three agents and `[DONE]`, and a non-streaming follow-up with all session ids unchanged and no lock or saved turns left. Evidence is in `/private/tmp/claude-1227099725/s/792996557660/scratchpad/e2e-serve/`.

### Plan tasks
All 5 tasks are checked and each is backed by code or tests:
- **1:** `run-world.ts`, `runner.ts:24`, `state.lockHolder`, the CLI spawn test, and abort tests 40 and 41.
- **2:** `server.ts`, the `serve` subcommand, and every planned test bullet, including the lock-race test, which now exists.
- **3:** the living doc section (now also mentioning the reply text when the lock is taken while waiting), the `README.md` line, the superseded notes in the runner REQ, and the E2E spec.

### Constraints (all hold)
- **No new dependencies:** `package.json` is unchanged.
- **Command line unchanged:** existing tests are unmodified, and the CLI spawn test passes. The one intended change is that a bare `serve`, or `serve` followed by an option, starts the server; the REQ's command syntax requires it, the living doc states it, and a test covers it.
- **Size:** server 134 lines (limit about 200); total 831 (limit 870).

### Remaining notes
- **Open WebUI (scenario 3) not run:** it needs your approval to download Open WebUI. No real chat UI has been checked against the endpoint, only `curl` against the documented OpenAI format. If a UI chokes on something (for example the keep-alive comments or the role chunk), the cause is in the stream format and the recovery is a code change in `server.ts`. This is not an acceptance criterion.
- **Arrival order** is checked by my throwaway run and code reading, not by a test in the repo.

VR passed: all acceptance criteria complete
VR risk: non-low — no real chat UI has been tried against the endpoint (scenario 3 needs your approval to download Open WebUI), and the real two-process lock race is covered by a same-path simulation, not reproduced.
VR review round: 2; reviewer: reused
