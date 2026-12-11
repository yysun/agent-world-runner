# E2E: lighter sessions (live)

> Superseded in part by [req-standalone-runner](../reqs/2026/12/11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key. The current check is [test-standalone-runner](test-standalone-runner.md).

Uses the Claude subscription and the ChatGPT subscription. Budget: 10 agent turns.

## Preconditions

- `claude auth status` reports a claude.ai login.
- `codex` is logged in with ChatGPT.
- A sibling agent-world-skill clone, or `AGENT_WORLD_ROUTER` set.
- A scratch copy of `examples/debate` (pro on claude, con on codex, judge on claude) without
  `.llm-router/`, `.agent-world/agent-world-state.json` or `.agent-world/handoffs/`.

## Scenario 1: a follow-up resumes the same sessions with only new messages

- Action: run `llm-router --world <copy> "Should small teams adopt monorepos?"`.
- Expected:
  - The run reaches `== done ==` with pro, con and judge, and exits 0.
  - `.llm-router/sessions.json` holds only `provider` and `sessionId` per agent.
- Action: `LLM_ROUTER_DEBUG=1 llm-router --world <copy> "Now answer for a 200-person company."`.
- Expected:
  - Exit 0, with the same three session ids as before.
  - Each resumed turn's debug text says "New messages since your last turn".
  - None of those turns contains the first question, and none contains the agent's own earlier
    message.

## Scenario 2: a changed prompt keeps the session

- Action: append "Always start your reply with the word BRAVO." to `prompts/pro.md`. Then run
  `llm-router --world <copy> "Final round: one sentence each."`.
- Expected:
  - pro's session id is unchanged, and no "new session" notice is printed.
  - Exit 0.
  - (Observed 2026-12-08: pro's reply did not start with BRAVO, because the session keeps its
    starting prompt. The user chose "never restart, both".)
