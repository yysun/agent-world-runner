# agent-world-runner

A lightweight runner for agent-world workflows (formerly llm-router). Choose automatic steps, guided
decisions or free discussion through [workflow.routing](.docs/agent-world-runner.md#routing).
Worlds without the field keep their original handoffs. The runner runs each turn on your Claude
subscription (Claude Code), ChatGPT subscription (Codex) or your own agent-cli (API-key billed,
read-only tools plus web fetch). Each agent keeps its history and memory in its own backend session;
the runner stores only the session id.

```bash
cd examples/debate
node ../../src/cli.ts "Should small teams adopt monorepos?"
```

Start your own world from a workflow pattern, then talk to it one message per line:

```bash
node src/cli.ts init debate-ping-pong-loop --dir ../my-debate
node src/cli.ts chat --world ../my-debate
```

Requirements: Node ≥ 22.18, and whichever of `claude` (logged in with a claude.ai subscription),
`codex` (logged in with ChatGPT) and `agent-cli` (with `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GOOGLE_API_KEY`, or `AZURE_OPENAI_API_KEY` and `AZURE_OPENAI_RESOURCE_NAME` set, plus
`AZURE_OPENAI_API_VERSION` (recommended), or a local Ollama) your agents use. Nothing else needs to
be cloned.

To chat from a UI such as Open WebUI, serve worlds as an OpenAI-compatible endpoint on 127.0.0.1.
It has no API key, so any local process or Docker container can use it:

```bash
node src/cli.ts serve --world examples/debate
```

For development, run `npm run dev` from the repository root. It serves `examples/debate` at
`http://127.0.0.1:8787/v1` and restarts when server code changes. To use another port, run
`npm run dev -- --port 8788`.

Configuration, the endpoint, sessions, recovery, limits and moving a world from llm-router:
[.docs/agent-world-runner.md](.docs/agent-world-runner.md).

Tests (no network or subscriptions): `npm test`.
