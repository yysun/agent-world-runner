# AP: OpenAI-compatible endpoint

REQ: `.docs/reqs/2026/12/08/req-openai-endpoint.md`

Story Git base: `fc3fe51` (end of story llm-router-runner).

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
    `Authorization: Bearer <key>` required, else 401; POST bodies need `Content-Type:
    application/json` (else 415) and ≤ 1 MB (else 413). Plain-text CSRF posts are refused by the
    content-type rule; DNS rebinding by the `Host` rule. No CORS headers are sent.
  - `GET /v1/models` → `{object: "list", data: [{id, object: "model", created, owned_by: "llm-router"}]}`.
  - `POST /v1/chat/completions` → validate JSON, model and a final `user` message (string, or array
    of parts whose `text` parts are joined with a newline); otherwise OpenAI error shape
    `{error: {message, type, code}}` with 400/404.
  - Per-world serial queue (promise chain) so requests to one world run in arrival order; inside the
    queued task `openWorld` takes the file lock; `LockError` → 409 (headers not yet sent).
  - After the lock: stream mode writes SSE headers, a role chunk, one content chunk per agent message
    (`\n\n**@<agent>** · <provider>/<model>\n\n<text>\n`) and per notice (`\n\n> <notice>\n`), a
    final chunk with `finish_reason: "stop"`, then `data: [DONE]`; an SSE comment every 15 s keeps
    idle connections open. Non-stream mode collects the same text into one `chat.completion`
    (usage reported as zeros). The router's `done` final text is not repeated (it is the last agent
    message). Run errors and `blocked` reach the text through notices; HTTP status stays 200 once a
    run has started.
  - Client disconnect before the response ends → abort the run's signal; saved turns finish on the
    next request (existing recovery).
- **CLI:** `llm-router serve --world <dir> [--world <dir> …] [--port <n>]`; existing commands and exit
  codes unchanged.
- **Docs:** living doc section with Open WebUI / LibreChat setup: base URL
  `http://127.0.0.1:8787/v1` (or `http://host.docker.internal:8787/v1` from Docker), any API key
  unless `LLM_ROUTER_API_KEY` is set, set the UI's task/title model to another model so title and
  tag requests do not run the workflow, and the limits (last message only, one conversation per
  world, regenerate = new turn). One-line superseded note on the runner REQ's listener constraint.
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

- [ ] `src/run-world.ts` (`openWorld`), `src/cli.ts` uses it; the CLI's SIGINT keeps `killAll`, the
      run itself relies on the signal. Existing tests pass unchanged.

### 2. Server

- [ ] `src/server.ts` per decisions; `serve` subcommand in `src/cli.ts`.
- [ ] `test/server.test.ts` with fake adapters and the real router:
      - binds 127.0.0.1; `/v1/models` lists world ids; duplicate ids refuse to start;
      - streaming reply has role chunk, three labelled agent messages, stop chunk and `[DONE]`;
      - non-streaming reply holds all agent messages; follow-up reuses sessions;
      - only the last user message reaches the world; array text parts are joined;
      - two concurrent requests to one world run one after the other;
      - a CLI-held lock gives 409;
      - a client disconnect mid-run aborts it and the next request finishes the saved turn;
      - wrong `Host` 403, `text/plain` 415, missing/incorrect key 401 when `LLM_ROUTER_API_KEY` is set;
      - unknown model 404, malformed JSON 400, no user message 400, all in the OpenAI error shape.

### 3. Docs

- [ ] `.docs/llm-router.md` serve section; README line; superseded note in the runner REQ.
- [ ] E2E spec `.docs/tests/test-openai-endpoint.md` (created with this plan).

## Validation

- `npm test`; `npm run size`.
- Live E2E: `.docs/tests/test-openai-endpoint.md` (≤ 6 agent turns).
