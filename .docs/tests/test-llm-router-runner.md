# E2E: llm-router runner (live)

> Superseded in part by [req-standalone-runner](../reqs/2026/12/11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key. The current check is [test-standalone-runner](test-standalone-runner.md).

> Superseded for Ollama by [req-lighter-sessions](../../reqs/2026/12/08/req-lighter-sessions.md): Ollama is no longer supported, so the judge runs on Claude and Scenario 3's Ollama history file no longer exists. The current live check is [test-lighter-sessions](test-lighter-sessions.md).

Live runs use the user's Claude subscription, ChatGPT subscription and local Ollama. Budget: at most
the three scenarios below once each (≤ 10 agent turns).

## Preconditions

- `claude auth status` reports `authMethod: claude.ai`.
- `codex` is logged in with a ChatGPT account.
- Ollama is running at `http://localhost:11434` with the model named in
  `examples/debate/llm-router.json`.
- A fresh copy of `examples/debate/` in a scratch folder (no `.agent-world/agent-world-state.json`,
  no `.llm-router/`), with `router` pointing at agent-world-skill's router.

## Scenario 1: debate runs end to end across three backends

- Action: in the scratch folder run `node <repo>/src/cli.ts "Should small teams adopt monorepos?"`.
- Expected: messages print from `@pro (claude/…)`, `@con (codex/…)` and `@judge (ollama/…)` in
  workflow order; the router returns `done` and the judge's final content prints; exit code 0;
  `.llm-router/sessions.json` holds one session id per agent.

## Scenario 2: follow-up continues the same sessions

- Action: run `LLM_ROUTER_DEBUG=1 node <repo>/src/cli.ts "Now argue it for a 3-person startup."`.
- Expected: the router returns `done` and the run exits 0 (any `blocked` result fails this
  scenario); each agent keeps its session id from scenario 1; the debug turn text sent to `@pro`
  contains the new human message and no message it already received in scenario 1.

## Scenario 3: lost session recovers with a notice

- Action: delete the judge's Ollama history file under `.llm-router/ollama/`, then run a third
  message that reaches the judge.
- Expected: `notice: @judge lost its earlier memory; starting a new session` prints; the judge gets a
  new session id and answers; exit 0.
