# REQ: llm-router runner

> Superseded in part by [req-standalone-runner](../11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key.

## Problem

agent-world is too heavy for one job: sending each user message to the right named agent by
`@mention` and letting agents hand work along a user-defined workflow graph. It bundles chat
session management, UI, CLI, queues, approvals, skills and MCP. The user wants a lightweight
router that:

- reuses the workflow graph and `@mention` routing already implemented in agent-world-skill's router
  (`agent-world-skill/skills/agent-world/scripts/agent-world-router.js`), instead of rewriting it;
- runs agents on the user's own ChatGPT subscription (Codex CLI), Claude subscription (Claude Code
  CLI) and local Ollama, as shiqu-docker does (Ollama superseded by [req-lighter-sessions](req-lighter-sessions.md));
- lets each agent keep its own memory in its backend's session rather than in a router-managed
  transcript.

## Outcome

A command, run from a project folder that holds an agent-world world (`.agent-world/world.json`),
takes one user message, drives agent-world-skill's router until the run ends, executes every agent
turn the router returns on the backend configured for that agent, and prints each agent message.

## Acceptance criteria

- [x] Running the command with a message in a folder holding a world and an llm-router config sends
      the message to agent-world-skill's router through its file interface
      (`node <router> file --request … --result …`) and follows the returned result types until
      `done`, `blocked` or `idle` with nothing awaited.
- [x] Each agent's backend and model come from an llm-router config file; the world file and the
      router are used unchanged. Every agent in the world must be configured, checked before any
      router or backend call.
- [x] Claude agents run through the Claude Code CLI only with a claude.ai subscription login; any
      other login stops the turn with a clear error and no API-billed call.
- [x] Codex agents run through `codex app-server` only with a ChatGPT login; any other login stops
      the turn with a clear error.
- [x] Ollama agents run through Ollama's OpenAI-compatible chat endpoint. (Superseded: Ollama removed by [req-lighter-sessions](req-lighter-sessions.md).)
- [x] Agents run text-only: no shell, file, web, image, MCP or other tools on any backend.
- [x] The first turn of an agent starts a backend session carrying the agent's system prompt; later
      turns of the same agent, including in later runs and later command invocations, continue the
      same session by its stored id. A changed provider, model or system prompt starts a new session.
      (Superseded by [req-lighter-sessions](req-lighter-sessions.md): only a provider change does.)
- [x] A continued session receives only the scoped-context messages it has not already received,
      always including the message that routed the turn, plus the workflow step and allowed next
      agents; the agent's own earlier messages are not resent. (Superseded by
      [req-lighter-sessions](req-lighter-sessions.md): messages after the agent's own last one.)
- [x] When a stored session no longer exists in its backend, the runner starts a new session for
      that agent, sends the full scoped context including the agent's own earlier messages, and
      prints a notice that the agent's earlier memory was lost. Other backend failures do not discard
      the session.
- [x] Turns of a batch (`agent_instruction_batch`) for different agents run in parallel; turns of the
      same agent never run concurrently.
- [x] A `host_action` is answered to the router as `denied` (llm-router runs agents text-only), a
      notice naming the requesting agent and action prints, and the run continues as the router
      directs; no host work is performed.
- [x] `blocked` prints the router's code and reason and exits non-zero; `done` prints the final
      content and exits zero.
- [x] A router or backend failure prints a clear error and exits non-zero without writing a
      completion for the failed turn. Turns that were dispatched but not completed (failure,
      interruption) are finished at the start of the next command run, before its new message, so the
      world never stays stuck; saved turns the router no longer has are dropped with a notice. A
      `--reset` option clears the router's run state and the runner's saved turns while keeping
      agent sessions.
- [x] A second command run on the same world while one is active is refused with a clear message.
- [x] Live acceptance: the debate world (pro, con, judge) runs end to end to `done` with agents spread
      over Claude, Codex and Ollama, and a follow-up message reuses the same session ids.
      (Ollama superseded by [req-lighter-sessions](req-lighter-sessions.md).)

## Constraints

- Lightweight: no runtime dependencies beyond Node.js and the three backends; runner code (excluding
  tests) about 600 lines or less.
- The router is invoked only through its documented file interface; its internals are not imported
  or modified. Tested against agent-world-skill commit `07a5415`.
- Subscription use is personal and local: the runner makes no network listener. (Superseded in part
  by [req-openai-endpoint](req-openai-endpoint.md): `serve` listens on 127.0.0.1 only.)
- Router messages and backend output may contain user content; error messages must not dump raw
  backend stderr.

## Non-goals

- Token streaming, a UI, an HTTP or OpenAI-compatible endpoint. (The endpoint is superseded by
  [req-openai-endpoint](req-openai-endpoint.md).)
- Executing `host_action` requests or giving agents tools.
- Model fallback between backends or retry on rate limits.
- Editing worlds (agent-world-skill's Studio does that) or reimplementing routing rules.
  (Creating worlds from patterns superseded by [req-chat-and-init](req-chat-and-init.md).)
- API-key billed providers.
- Honouring `world.json`'s `dispatch.model`/`dispatch.tools` (llm-router's config decides).

## Supersedes / living docs

- Supersedes nothing (new project).
- New living doc: `.docs/llm-router.md`.

## Blocking questions

None.
