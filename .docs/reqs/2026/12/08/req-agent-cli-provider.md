# REQ: agent-cli as a provider

> Superseded in part by [req-standalone-runner](../11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key.

## Problem

The user's own agent-cli (`../agent-cli`, installed as `agent-cli`) now keeps chats that can be
resumed by id. `--new-chat` prints `chat_id=<id>` to stderr, and `--chat-id <id>` resumes. The
user wants it as a third kind of agent next to Claude Code and Codex, in line with the
lighter-sessions direction: the agent CLI keeps the session, history and memory, and llm-router
keeps only the id.

## Outcome

An agent configured with `"provider": "agent-cli"` runs each turn through `agent-cli`, in a chat
that agent-cli keeps. agent-cli calls a model API with an API key. The user approved that cost and
approved passing the key to agent-cli only. agent-cli runs with read-only tool permission, as the
user approved.

## Acceptance criteria

### Configuration

- [x] `provider` may be `agent-cli`, with `model` in the form `<llm-provider>/<model>`, for example
      `google/gemini-2.5-flash`. The text before the first `/` maps to agent-cli's `--provider`,
      and the rest to `--model`.
  - `openai` alone, or no `model`, uses agent-cli's default model.
  - The LLM providers accepted are `openai`, `anthropic`, `google`, `azure` and `ollama` (the last two
    added at the user's request on 2026-12-09); for `azure` the model is the Azure OpenAI deployment
    name, and `ollama` needs no key (`OLLAMA_BASE_URL`, local by default). Azure turns run with
    `--reasoning-effort none` (required by gpt-6-luna).
  - A config naming another provider, or any provider but `openai` without a model, is refused when
    it loads, with an error naming the agent.
- [x] The agent id of an agent-cli agent must be a single safe path segment (letters, digits, `-`,
      `_`). Any other id is refused at config load.
- [x] The executable is `agent-cli` on PATH, or `AGENT_CLI_BIN` when set.
- [x] Hints and errors that list providers (`init`'s next-step hint, the Ollama refusal) name
      `claude`, `codex` and `agent-cli`.

### Sessions

- [x] An agent's first turn starts a chat with `--new-chat`, and the `chat_id` agent-cli prints is
      saved as the agent's session id. Later turns resume it with `--chat-id`.
  - The sessions rules of the lighter-sessions story apply unchanged: which messages are sent, the
    provider-change notice, and keeping the session on a model change.
- [x] Each agent-cli agent works in its own workspace folder `<world>/.llm-router/agent-cli/<id>/`.
      The agent's current system prompt is written to that workspace's `AGENTS.md` before every turn.
  - agent-cli rebuilds its system prompt on every turn, so a prompt edit takes effect on the next
    turn, unlike Claude Code and Codex. The docs state this per backend.
  - agent-cli never uses the world folder itself, so the world's `.agent-world/` is never read or
    written by agent-cli.
- [x] When agent-cli reports that the chat no longer exists, the turn restarts as a new chat with the
      full scoped context and the notice `@<agent> lost its earlier memory`.

### Credentials, tools and limits

- [x] agent-cli receives the allowlisted environment that every CLI gets, plus:
  - only the variables its selected LLM provider needs (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
    `GOOGLE_API_KEY`, or for Azure `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_RESOURCE_NAME`,
    `AZURE_OPENAI_API_VERSION` when set, and `AZURE_OPENAI_DEPLOYMENT_NAME` set from the model; for
    Ollama only `OLLAMA_BASE_URL`);
  - `AGENT_CLI_GLOBAL_SKILLS=false`.
  - Claude Code and Codex still never receive API keys.
  - When the key is missing from llm-router's environment, the turn fails before agent-cli starts
    with `AGENT_CLI_KEY_MISSING: <variable name>`. The value is never printed.
- [x] Every agent-cli turn runs with `--tool-permission read` and `--web-search false`, and the turn
      text follows `--`, so it is never read as a flag. agent-cli blocks writes and shell commands,
      and file reads stay inside the agent's workspace.
  - agent-cli's `web_fetch` tool stays on and can GET any URL, including localhost and LAN hosts.
    The user accepted this on 2026-12-09 ("Accept and document").
  - The docs say plainly that agent-cli agents have tools, can fetch URLs, and are not text-only.
- [x] A turn text too large to pass as one argument (over 100 000 bytes) fails before agent-cli
      starts with `TURN_TOO_LARGE`, and the session is kept.
- [x] A failed run, a timeout, an interrupt and an output limit behave like the other CLIs: a
      backend error without saving a broken session, and the process group is killed.
- [x] The docs state:
  - that agent-cli resends the whole chat each turn, so cost grows with chat length;
  - that a chat larger than the model's context fails every turn until the agent's `sessions.json`
    entry is removed;
  - that the turn text is visible to other local users in the process list.

### Unchanged

- [x] Claude Code and Codex agents, the run path, routing, recovery, `chat`, `init` and `serve`
      behave as before.

### Live acceptance

- [x] A world with an agent-cli agent runs a message to `done`, then a follow-up.
  - The follow-up resumes the same `chat_id`.
  - That chat's `messages.jsonl` holds both user turns.

## Constraints

- No new dependencies. Core size grows by about 70 lines (the adapter plus a few lines of wiring).
- agent-cli is not modified by this story. (The user directed "Fix in ../agent-cli" on 2026-12-09;
  the prompt change tried there, 08ac9d9/c036260, did not fix the dropped stop token and was
  reverted in 8df2147/7322f90, so agent-cli ends the story unchanged.)
- The run-ending fix went into agent-world-skill's router at the user's direction ("Fix
  agent-world-router.js", 2026-12-09; fa46836, eca0139): in edge-enforced worlds a last step's reply
  now completes the run without the stop token. This applies to Claude and Codex agents too.

## Non-goals

- Strict text-only agent-cli (it would need a no-tools option in agent-cli).
- Configuring other agent-cli options (temperature, past messages, reasoning effort).
- Other LLM providers of agent-cli (xai, openai-compatible); added when needed.
- Other CLIs (Copilot, OpenCode, Pi).

## Supersedes

- Living docs whose rules change: `.docs/llm-router.md` (Configuration, Backends, the text-only
  statement, the environment allowlist, the prompt-keeping rule now stated per backend) and
  `README.md` (requirements).
- `req-lighter-sessions.md`'s "`provider` is `claude` or `codex`" becomes "`claude`, `codex` or
  `agent-cli`" (one-line note).

## Blocking questions

None.
- 2026-12-09: the user accepted agent-cli's `web_fetch` (arbitrary GETs, no agent-cli flag to turn
  it off) with "Accept and document".
- The alternative, an agent-cli option that turns built-in tools off before this story, was
  declined.
