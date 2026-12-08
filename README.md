# llm-router

A lightweight runner for [agent-world-skill](../agent-world-skill) workflows: agent-world-skill's
router decides which agent speaks next by `@mention` and workflow graph, and llm-router runs each
agent turn on your Claude subscription, ChatGPT subscription or local Ollama, keeping every agent's
memory in its own backend session.

```bash
cd examples/debate
node ../../src/cli.ts "Should small teams adopt monorepos?"
```

Requirements: Node ≥ 22.18, a cloned agent-world-skill, and whichever of `claude` (logged in with a
claude.ai subscription), `codex` (logged in with ChatGPT) and Ollama your agents use.

Configuration, sessions, recovery and limits: [.docs/llm-router.md](.docs/llm-router.md).

Tests (no network or subscriptions): `npm test`.
