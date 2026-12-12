# REQ: OpenAI-compatible endpoint

> The [current server behavior](../../../agent-world-runner.md#serving-an-openai-compatible-endpoint)
> supersedes the single-conversation limit and shared recovery rules for DeepSeekHarness chats.

> Superseded in part by [req-standalone-runner](../11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key.

## Problem

llm-router runs a world only from the command line. The user wants to connect a chat UI (for
example Open WebUI or LibreChat) to it, and these UIs speak the OpenAI chat-completions API.

## Outcome

> The rule "`serve` followed by words is a message" is superseded by the command-word rule in
> [req-chat-and-init](req-chat-and-init.md).

`llm-router serve` exposes one or more worlds on the local machine as OpenAI-compatible "models".
Sending a chat message to a model runs that world exactly as the command line does and returns every
agent message produced by the run.

## Acceptance criteria

- [x] `llm-router serve --world <dir> [--world <dir> …] [--port <n>]` starts an HTTP server bound to
      `127.0.0.1` only; there is no option to bind another address.
- [x] `GET /v1/models` lists one model per world, with the world's `world.id` as the model id; two
      worlds with the same id are refused at startup.
- [x] `POST /v1/chat/completions` with `stream: true` returns Server-Sent Events in the OpenAI
      `chat.completion.chunk` format: each agent message streams as it completes, labelled with the
      agent and backend, followed by `data: [DONE]`.
- [x] The same request with `stream` false or absent returns one `chat.completion` whose content
      holds every agent message of the run.
- [x] Only the last user message of the request is sent to the world; earlier messages are ignored,
      because agents keep their own memory. Text parts of array-style content are joined.
- [x] A run behaves as the command line: same router, sessions, recovery of saved turns, host-action
      denial, run lock. Notices, `blocked` results and errors appear in the reply text; the stream
      still ends with `[DONE]`.
- [x] Requests to the same world run one at a time, in arrival order; a world already locked by a
      command-line run when the request arrives answers HTTP 409; a command-line run that takes the
      world while the request is queued is reported in the reply text.
- [x] A client that disconnects stops the run as an interrupt does: no new turns start and unfinished
      turns are finished on the next request.
- [x] Requests from web pages are refused: the `Host` header must name `127.0.0.1`, `localhost`,
      `[::1]` or `host.docker.internal` (a UI running in Docker) with the server's port, and the body
      must be sent as `application/json`.
- [x] If `LLM_ROUTER_API_KEY` is set, requests without `Authorization: Bearer <key>` get HTTP 401. (Superseded by [req-standalone-runner](../11/req-standalone-runner.md): `serve` has no API key.)
- [x] Errors before a run starts (unknown model, malformed body, no user message) return the OpenAI
      error shape `{error: {message, type}}` with a 4xx status.
- [x] Live acceptance: against the debate world, `GET /v1/models` and a streaming chat completion
      return all three agents' messages and `[DONE]`; a non-streaming follow-up reuses the sessions.

## Constraints

- No new dependencies; Node's built-in `http`.
- Changes the earlier "no network listener" constraint
  (`.docs/reqs/2026/12/08/req-llm-router-runner.md`): the only listener is loopback-only, at the
  user's request.
- The command-line behaviour and exit codes stay unchanged.
- Server code about 200 lines or less.

## Non-goals

- Token-by-token streaming, tool or function calling, images, embeddings, `/v1/completions`.
- Several independent conversations per world, or mapping UI chat ids to worlds.
- Rewinding agent memory when a UI edits or regenerates an earlier message.
- Detecting UI side requests (titles, tags); documented as a UI setting instead.
- Serving anyone but the local user.

## Supersedes / living docs

- Partly supersedes the "no network listener" constraint of `req-llm-router-runner.md` (one-line
  note there).
- Changes living doc `.docs/llm-router.md` (new "Serving an OpenAI-compatible endpoint" section).

## Blocking questions

None.
