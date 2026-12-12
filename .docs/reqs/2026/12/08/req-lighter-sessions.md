# REQ: lighter sessions (Claude Code and Codex only)

> The two-field rule for new subscription sessions is superseded by [isolated profiles](../12/req-isolate-runner-sessions.md).

## Problem

The user wants each agent CLI to own its session, message history and memory. llm-router should
only remember how to get back to each agent's session. Today llm-router does more than that:

- it keeps a list of every message key each session has received;
- it hashes each agent's system prompt and starts a new session when the prompt, model or provider
  changes;
- it stores Ollama chat histories itself, because Ollama has no sessions.

That bookkeeping is the session management the user wants gone. The user chose to support only the
two CLIs that keep their own sessions: Claude Code (`--session-id` / `--resume`) and Codex
(`thread/start` / `thread/resume`). Ollama is dropped.

Probe evidence (`.docs/probes/stateless-turns-2026-12-08.md`):
- Backend sessions keep every earlier constraint of a 5-message chat and get cache reads.
- The router's context for a new message holds only that message's run, so the backend session is
  what carries memory across messages.

## Outcome

Per agent, llm-router stores only the provider and the backend's session id. Claude Code and Codex
keep everything else, including the system prompt a session started with. Each turn sends the
agent's current model and the messages the agent has not seen. Those messages are worked out from
the router's context, not from a stored list.

## Acceptance criteria

### Sessions

- [x] `.llm-router/sessions.json` holds, per agent, only `provider` and `sessionId`.
  - A file written by the previous version still works: its existing session ids are reused, and
    its extra fields are ignored and dropped on the next write.
- [x] An agent's first turn starts a backend session. Its later turns, in later runs, chat
      messages, server requests and command invocations, continue that session by its stored id.
- [x] A continued session receives, from the turn's scoped context, the messages that come after
      the agent's own last message. If the agent's own message is not in the context, it receives
      the whole scoped context. It always receives:
  - the message that routed the turn;
  - the workflow step and the allowed next agents.

  The agent's own earlier messages are never resent to a continued session.
- [x] A changed model takes effect on the agent's next turn in the same session, for both
      providers.
- [x] A session keeps the system prompt it started with, for both providers.
  - Codex ignores new instructions on resume and on fork (probe 1a).
  - Claude Code ignores a changed `--system-prompt-file` on resume (ET probe, 2026-12-08).
  - The user chose "never restart" for both: a prompt edit starts no new session and prints no
    notice.
  - The docs say how to apply an edited prompt: remove that agent's entry from
    `.llm-router/sessions.json` between runs. The agent then starts a new session with the new
    prompt and loses its earlier memory.
- [x] A changed provider (claude ↔ codex) starts a new session for that agent, with a notice.
- [x] When the stored session no longer exists in its backend, a new session starts with the full
      scoped context and the notice `@<agent> lost its earlier memory`. This is unchanged. Other
      backend failures keep the session.
- [x] Sessions are saved by the backends as before. Claude sessions stay resumable, and Codex
      threads are not ephemeral.

### Providers

> Superseded in part by [req-agent-cli-provider](req-agent-cli-provider.md): `provider` may also be `agent-cli`.

- [x] `provider` is `claude` or `codex`. A config naming `ollama` is refused before anything runs,
      with an error that names the agent and says only Claude Code and Codex are supported. The
      Ollama adapter, `baseUrl`, and the `.llm-router/ollama/` folder are gone. An existing
      `ollama/` folder is left untouched.
- [x] `examples/debate` runs on Claude Code and Codex only.

### Unchanged

- [x] The run path, routing, recovery of saved turns, host-action denial, lock, `chat`, `init`,
      `serve` and every existing notice and exit code behave as before, except for the session
      notices above.

### Live acceptance

- [x] A world with a Claude agent and a Codex agent runs a message to `done`, then a follow-up
      message.
  - The follow-up resumes the same two session ids.
  - The debug output shows that each resumed turn sent only the new messages.
- [x] Changing an agent's system prompt between messages keeps its session id and prints no notice
      (ET scenario 2).

## Constraints

- No new dependencies. Core code size must not grow (`npm run size`, core 1059 lines at the base).
- `world.json` and `llm-router.json` keep their formats, apart from `ollama` being refused.

## Non-goals

- Other agent CLIs (Copilot, OpenCode, Pi, agent-cli).
- Moving the router into this project (one project).
- Letting agents use tools.

## Supersedes

- `req-llm-router-runner.md`:
  - "Ollama agents run through Ollama's OpenAI-compatible chat endpoint";
  - "A changed provider, model or system prompt starts a new session";
  - the "has not already received" rule for continued sessions.
- Living docs whose rules change: `.docs/llm-router.md` (Configuration, Backends, Sessions and
  memory, Recovery and state) and `README.md` (requirements).

## Blocking questions

None. The user chose this scope: Claude Code and Codex only, with llm-router keeping just the
session id.
