# AP: OpenAI-compatible endpoint

REQ: `.docs/reqs/2026/12/08/req-openai-endpoint.md`

Story Git base: `fc3fe51` (end of story llm-router-runner).

Milestones: `7efa7d7` server, shared run path, tests and docs — `npm test` 42/42, `npm run size` 824 lines.
`f196327` CR round 1 fixes (other world in flight across a disconnect, shutdown during a run,
`serve` parsing, second signal, `--port` check, socket closed before queueing) — `npm test` 44/44, 831 lines.

## Outcome

`llm-router serve` serves worlds as OpenAI chat-completions models on 127.0.0.1, reusing the
existing runner for every request.

## Boundaries and decisions

- **Shared run path:** extract the per-run setup from `src/cli.ts` into `src/run-world.ts`:
  `openWorld(dir, {adapters?})` loads config, opens state and takes the run lock (throws `ConfigError`
  / `LockError` before anything runs), returning `{config, run(message, output, signal), reset(),
  release()}`. The CLI and the server both use it, so they cannot drift. The adapters factory is
  injectable for tests only.
- **Interrupts per run:** abort is per run through the `AbortSignal` the adapters already honour
  (`startCli` kills that run's process group). The global `killAll` stays only in the CLI's SIGINT
  handler; the server never calls it, so one client's disconnect cannot kill another world's run.
- **Server (`src/server.ts`, Node `http`):**
  - Always binds `127.0.0.1` (`--port`, default 8787; `0` picks a free port).
  - Worlds load at startup through `loadConfig` (fails fast on config errors); model id =
    `world.json` `world.id`, falling back to the folder name; duplicate ids refuse to start.
  - Request guard, in order: `Host` header hostname ∈ {`127.0.0.1`, `localhost`, `[::1]`,
    `host.docker.internal`} and port = the server's port, else 403; `LLM_ROUTER_API_KEY` set →
    `Authorization: Bearer <key>` required, else 401; POST bodies need media type `application/json`
    (parameters such as `charset` ignored; else 415) and ≤ 16 MB (else 413; UIs resend the whole
    history). Guard failures also use the OpenAI error shape.
  - Startup prints a warning when `LLM_ROUTER_API_KEY` is unset: any local process, including
    Docker Desktop containers through `host.docker.internal`, can then use the subscriptions. Plain-text CSRF posts are refused by the
    content-type rule; DNS rebinding by the `Host` rule. No CORS headers are sent.
  - `GET /v1/models` → `{object: "list", data: [{id, object: "model", created: <int seconds>, owned_by: "llm-router"}]}`.
  - `POST /v1/chat/completions` → validate JSON, model and a final `user` message (string, or array
    of parts whose `text` parts are joined with a newline); a last message that is not `user` (for
    example a UI's "continue response") is 400; errors use `{error: {message, type, code}}` with
    400/404.
  - Before queueing, a lock probe (`lockHolder()`: a live pid other than the server's own) answers
    409 at once when a command-line run holds the world. Then the request joins the world's serial
    queue (promise chain settling only when `run()` settles, never on response events). Stream mode
    sends SSE headers and keep-alive comments while queued. Inside the queued task: an already
    aborted request is skipped without touching the world; otherwise `openWorld` takes the file lock
    (a CLI that took it in the meantime → the lock error appears as reply text) and `release()` runs
    in `finally`.
  - The runner treats an already-aborted signal as stopping from the start, so a cancelled request
    never posts its message.
  - Stream mode then writes a role chunk, one content chunk per agent message
    (`\n\n**@<agent>** · <provider>/<model>\n\n<text>\n`) and per notice (`\n\n> <notice>\n`), a
    final chunk with `finish_reason: "stop"`, then `data: [DONE]`; an SSE comment every 15 s keeps
    idle connections open; writes stop once the response has ended or the socket is gone. Every chunk
    carries one shared `id`, `object: "chat.completion.chunk"`, integer `created`, `model` and
    `choices: [{index: 0, delta, finish_reason: null | "stop"}]`. Non-stream mode collects the same
    text into one `chat.completion` with `choices[0].message.role = "assistant"`,
    `finish_reason: "stop"` and usage reported as zeros. The router's `done` final text is not repeated (it is the last agent
    message). Run errors and `blocked` reach the text through notices; HTTP status stays 200 once a
    run has started.
  - Client disconnect (`res.on('close')` while `!res.writableEnded`) → abort the run's signal;
    saved turns finish on the next request (existing recovery) and appear at the start of its reply.
  - Each request handler has its own catch; one failing request never crashes the server.
  - Shutdown: SIGINT/SIGTERM abort every request's controller, call `killAll()` (backends run in their
    own process groups and would otherwise keep spending quota), close the server, wait for runs to
    settle (locks released in `finally`), then exit. `main()` stays pending until the server closes;
    a listen error (e.g. EADDRINUSE) exits 1.
  - No router timeout: killing the router mid-write could truncate its non-atomic state file, and a
    hung router is hypothetical (pre-existing in the CLI). Shutdown waits for in-flight router calls;
    a second SIGINT/SIGTERM exits at once (a shared `stopping` flag).
- **CLI:** `llm-router serve --world <dir> [--world <dir> …] [--port <n>]`; existing commands and exit
  codes unchanged.
- **Docs:** living doc section with Open WebUI / LibreChat setup: base URL
  `http://127.0.0.1:8787/v1` (or `http://host.docker.internal:8787/v1` from Docker Desktop on
  macOS/Windows; not Docker Engine on Linux), the API key; turn off title, tag and follow-up
  generation (Open WebUI: Admin → Settings → Interface; LibreChat: `titleConvo: false`) because each
  side request would run the workflow and enter agent memory; suggest serving a scratch copy of a
  world first; limits (last message only, one conversation per world, regenerate = new turn,
  recovered turns appear at the start of the next reply, UI client timeouts such as Open WebUI's
  `AIOHTTP_CLIENT_TIMEOUT`). One-line superseded note on the runner REQ's listener constraint.
- **Size budget:** `src/server.ts` ≤ 200 lines; total source ≤ 870 lines (`npm run size`).

## Risks

- UIs send side requests (titles, tags, follow-up suggestions) to the selected model; each would run
  the workflow and spend quota. Mitigation is documentation (task model setting); detection is a
  non-goal.
- UIs may time out on long runs; keep-alive comments and streaming mitigate, non-stream mode cannot.
- No live UI test unless the user approves downloading one (Open WebUI image or the OpenAI SDK); the
  live E2E uses `curl` against the documented OpenAI shapes.
- One-way changes: none (loopback listener, local files).

## Phased Tasks

### 1. Shared run path

- [x] `src/run-world.ts` (`openWorld`, adapters created per call), `src/cli.ts` uses it; the CLI's
      SIGINT keeps `killAll`, the run itself relies on the signal. Runner: an already-aborted signal
      stops at once. `state.lockHolder()`. Existing tests pass
      unchanged; new CLI spawn test sends a message through `cli.ts` with fake `claude` binaries.
- [x] Abort tests: `startCli` kills a sleeping fake binary on abort; a pre-aborted run posts no
      message.

### 2. Server

- [x] `src/server.ts` per decisions; `serve` subcommand in `src/cli.ts`.
- [x] `test/server.test.ts` with fake adapters and the real router:
      - binds 127.0.0.1; `/v1/models` lists world ids; duplicate ids refuse to start;
      - streaming reply has role chunk, three labelled agent messages, stop chunk and `[DONE]`;
      - non-streaming reply holds all agent messages; follow-up reuses sessions;
      - only the last user message reaches the world; array text parts are joined;
      - two concurrent requests to one world run one after the other;
      - a CLI-held lock gives 409; a lock taken by a CLI while a request is queued appears as reply
        text (both modes use reply text for this race); the lock file is gone after requests settle;
        (SS: the test breaks `llm-router.json` while the request is queued instead of taking the
        lock, because the in-process lock is released and retaken with no gap a test can enter; both
        are `openWorld` throwing, the branch that turns the failure into reply text);
      - a client disconnect mid-run aborts it (signal-honouring fake), another world's concurrent run
        completes unaffected, and the next request finishes the saved turn;
      - a request cancelled while queued never reaches the router;
      - `blocked` and a backend error appear in the reply text with status 200, in stream and
        non-stream mode, and the stream ends with `[DONE]`;
      - chunk, completion and models objects carry the required fields;
      - wrong `Host` 403, `text/plain` 415, `application/json; charset=utf-8` accepted,
        missing/incorrect key 401 when `LLM_ROUTER_API_KEY` is set, all in the OpenAI error shape;
      - last message not from the user → 400;
      - unknown model 404, malformed JSON 400, no user message 400, all in the OpenAI error shape.

### 3. Docs

- [x] `.docs/llm-router.md` serve section; README line; superseded note in the runner REQ.
- [x] E2E spec `.docs/tests/test-openai-endpoint.md` (created with this plan).

## Validation

- `npm test`; `npm run size`.
- Live E2E: `.docs/tests/test-openai-endpoint.md` (≤ 6 agent turns).
- TT (`f196327`): `npm test` 44/44, `npm run size` 831 lines (server 134).
- ET 2026-12-08 on `f196327` (scratch copy, 6 agent turns): scenario 1 passed (models list `debate`;
  stream of `chat.completion.chunk` with one id, role chunk, `@pro` claude/claude-sonnet-5-5,
  `@con` codex/gpt-6.2-sol, `@judge` ollama/gemma4:e4b in order, stop chunk, `[DONE]`; 27 s);
  scenario 2 passed (one `chat.completion` with all three agents on the 3-person-startup question;
  all session ids unchanged; no lock or saved turns left); SIGTERM shut the server down with exit 0.
  Scenario 3 (Open WebUI) not run: it needs the user's approval to download Open WebUI.
