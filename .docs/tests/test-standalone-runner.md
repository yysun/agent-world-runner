# E2E: standalone agent-world-runner

Requirement: [req-standalone-runner](../reqs/2026/12/11/req-standalone-runner.md)

Setup for every scenario: the sibling `../agent-world-skill` folder is moved aside,
`AGENT_WORLD_ROUTER` is unset, and `CLAUDE_BIN` points to a fake `claude` that replies with a fixed
text plus the stop token. A "debate copy" is a copy of `examples/debate` with every agent's provider
set to `claude`, so no real backend is called.

## 1. A new world runs with no skill checkout

- Given an empty temp folder.
- When the user runs `node src/cli.ts init direct-handoff --dir <tmp>`, then
  `node src/cli.ts --world <tmp> "hello"`.
- Then `init` writes `.agent-world/world.json`, the prompts and `agent-world-runner.json`, with no
  `world.eval.md` and no `router` entry. The run prints the agents' replies and exits 0, and
  `<tmp>/.agent-world/handoffs/` does not exist.

## 2. A world from before the rename is refused, then works after the move

- Given a debate copy whose config is named `llm-router.json` and which has a
  `.llm-router/sessions.json`.
- When the user runs a message, then runs the two `mv` commands from the docs and runs again.
- Then the first run exits 1 with an error that names `mv llm-router.json agent-world-runner.json`
  and says Claude agents start fresh after the move.
  After both moves the run succeeds, and `.agent-world-runner/sessions.json` still holds the earlier
  session ids. (The fake `claude` ignores its working folder, so this cannot show the fresh start a
  real Claude agent gets. The docs state that behaviour.)

## 3. serve needs no API key

- Given `serve --world <debate copy>` running with the fake `claude`.
- When a UI posts a chat completion with no `Authorization` header, then again with
  `Authorization: Bearer anything`.
- Then both get a 200 reply from the world. The server prints no API-key warning at start.
