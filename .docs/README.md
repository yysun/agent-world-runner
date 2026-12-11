# Documentation index

The code is the source of truth for behavior. The living guide describes current behavior. Dated story records are project history.

| Area | Coverage and governed paths | Living guide | Status |
| --- | --- | --- | --- |
| Workflow routing and execution | Handoffs, workflow graphs, and when a run ends. `src/router/`, `src/router-client.ts`, `src/run-world.ts`, `src/runner.ts` | [Runner overview](agent-world-runner.md#agent-world-runner) | current |
| Command-line usage | One-shot runs, command parsing, exit codes, and timeouts. `src/cli.ts` | [Usage](agent-world-runner.md#usage) | current |
| Interactive chat | Chat commands and interrupt behavior. `src/chat.ts` | [Chat](agent-world-runner.md#chat) | current |
| World scaffolding | Workflow patterns and generated world files. `src/init.ts`, `src/templates/` | [Creating a world](agent-world-runner.md#creating-a-world) | current |
| HTTP endpoint | Serving worlds, world selection (`model`), streaming replies, and local access. `src/server.ts` | [Serving an OpenAI-compatible endpoint](agent-world-runner.md#serving-an-openai-compatible-endpoint) | current |
| World configuration | Agent IDs, provider and model selection, and config validation. `src/config.ts` | [Configuration](agent-world-runner.md#configuration) | current |
| Backend adapters | Backend processes, credentials, and tool access. `src/adapters/` | [Backends](agent-world-runner.md#backends) | current |
| Sessions and memory | Session reuse, prompt context, and lost sessions. `src/runner.ts`, `src/prompt.ts`, `src/state.ts` | [Sessions and memory](agent-world-runner.md#sessions-and-memory) | current |
| Recovery and state | World locking, unfinished turns, and reset. `src/runner.ts`, `src/state.ts` | [Recovery and state](agent-world-runner.md#recovery-and-state) | current |
| Migration from llm-router | Config and state directory rename, environment variables, and session continuity. `src/config.ts`, `src/state.ts`, `src/cli.ts` | [Moving a world from llm-router](agent-world-runner.md#moving-a-world-from-llm-router) | current |
