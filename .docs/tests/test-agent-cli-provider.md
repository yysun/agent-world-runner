# E2E: agent-cli provider (live)

Uses the Claude subscription and agent-cli with an API key (API-billed; the 2026-12-09 run used
Azure OpenAI `gpt-6-luna`). Budget: 4 agent
turns.

## Preconditions

- `claude auth status` reports a claude.ai login.
- `agent-cli --help` lists `--chat-id`, and the chosen provider's variables are set (for Azure
  `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_RESOURCE_NAME`, `AZURE_OPENAI_API_VERSION`).
- An empty scratch folder `<scratch>/mixed`.

## Scenario 1: agent-cli agent resumes its chat

- Action: `llm-router init direct-handoff --dir <scratch>/mixed`. Then set `receiver` to
  `{"provider": "agent-cli", "model": "<llm-provider>/<model>"}` (e.g. `azure/gpt-6-luna`) and run
  `llm-router --world <scratch>/mixed "Plan a 3-day trip to Kyoto in two sentences."`.
- Expected:
  - `@sender (claude/…)` runs, then `@receiver (agent-cli/<llm-provider>/…)`, and `== done ==` prints.
  - Exit 0.
  - `sessions.json` holds receiver's `chat_id`.
  - `.llm-router/agent-cli/receiver/AGENTS.md` holds the receiver prompt.
  - The world's `.agent-world/` has no `chats/` folder.
- Action: `llm-router --world <scratch>/mixed "Make it a budget trip."`.
- Expected:
  - Exit 0, and receiver's session id is unchanged.
  - The answer is about a budget Kyoto trip.
  - `.llm-router/agent-cli/receiver/.agent-world/chats/<chat_id>/messages.jsonl` holds both user
    turns (the receiver's own memory, not the sender's restatement).
