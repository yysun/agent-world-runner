# E2E: OpenAI-compatible endpoint (live)

> Superseded in part by [req-standalone-runner](../reqs/2026/12/11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key. The current check is [test-standalone-runner](test-standalone-runner.md).

> Superseded for Ollama by [req-lighter-sessions](../../reqs/2026/12/08/req-lighter-sessions.md): `examples/debate`'s judge now runs on Claude, so expect `@judge (claude/…)`.

Uses the Claude and ChatGPT subscriptions and local Ollama. Budget: two runs of the debate world
(≤ 6 agent turns).

## Preconditions

- Same as `.docs/tests/test-llm-router-runner.md` (logins, Ollama model).
- A fresh copy of `examples/debate/` in a scratch folder with `router` pointing at agent-world-skill.
- `node <repo>/src/cli.ts serve --world <scratch> --port 8787` running.

## Scenario 1: models and a streaming reply

- Action: `curl -s http://127.0.0.1:8787/v1/models`, then
  `curl -sN http://127.0.0.1:8787/v1/chat/completions -H 'content-type: application/json' -d
  '{"model":"debate","stream":true,"messages":[{"role":"user","content":"Should small teams adopt monorepos?"}]}'`.
- Expected: the models list contains `debate`; the stream is `chat.completion.chunk` events whose
  content labels `@pro` (claude), `@con` (codex) and `@judge` (ollama) in that order, the last chunk
  has `finish_reason: "stop"`, then `data: [DONE]`.

## Scenario 2: non-streaming follow-up with UI-style history

- Action: POST without `stream`, with `messages` = the first question, an assistant message holding
  the previous reply, and a new user message "Now for a 3-person startup."
- Expected: one `chat.completion` whose content holds all three agents' messages about the new
  question; `.llm-router/sessions.json` session ids are unchanged from scenario 1.

## Scenario 3 (only with the user's approval to download Open WebUI)

- Connect Open WebUI to `http://host.docker.internal:8787/v1`, pick model `debate`, send a message.
- Expected: the three agent messages stream into the chat.
