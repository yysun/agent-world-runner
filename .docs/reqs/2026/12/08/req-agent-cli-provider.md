# REQ: agent-cli as a provider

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

- [ ] `provider` may be `agent-cli`, with `model` in the form `<llm-provider>/<model>`, for example
      `google/gemini-2.5-flash`. The text before the first `/` maps to agent-cli's `--provider`,
      and the rest to `--model`.
  - `openai` alone, or no `model`, uses agent-cli's default model.
  - The LLM providers accepted are `openai`, `anthropic` and `google`.
  - A config naming another provider, or `anthropic` or `google` without a model, is refused when
    it loads, with an error naming the agent.
- [ ] The agent id of an agent-cli agent must be a single safe path segment (letters, digits, `-`,
      `_`). Any other id is refused at config load.
- [ ] The executable is `agent-cli` on PATH, or `AGENT_CLI_BIN` when set.
- [ ] Hints and errors that list providers (`init`'s next-step hint, the Ollama refusal) name
      `claude`, `codex` and `agent-cli`.

### Sessions

- [ ] An agent's first turn starts a chat with `--new-chat`, and the `chat_id` agent-cli prints is
      saved as the agent's session id. Later turns resume it with `--chat-id`.
  - The sessions rules of the lighter-sessions story apply unchanged: which messages are sent, the
    provider-change notice, and keeping the session on a model change.
- [ ] Each agent-cli agent works in its own workspace folder `<world>/.llm-router/agent-cli/<id>/`.
      The agent's current system prompt is written to that workspace's `AGENTS.md` before every turn.
  - agent-cli rebuilds its system prompt on every turn, so a prompt edit takes effect on the next
    turn, unlike Claude Code and Codex. The docs state this per backend.
  - agent-cli never uses the world folder itself, so the world's `.agent-world/` is never read or
    written by agent-cli.
- [ ] When agent-cli reports that the chat no longer exists, the turn restarts as a new chat with the
      full scoped context and the notice `@<agent> lost its earlier memory`.

### Credentials, tools and limits

- [ ] agent-cli receives the allowlisted environment that every CLI gets, plus:
  - only the API key its selected LLM provider needs (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or
    `GOOGLE_API_KEY`);
  - `AGENT_CLI_GLOBAL_SKILLS=false`.
  - Claude Code and Codex still never receive API keys.
  - When the key is missing from llm-router's environment, the turn fails before agent-cli starts
    with `AGENT_CLI_KEY_MISSING: <variable name>`. The value is never printed.
- [ ] Every agent-cli turn runs with `--tool-permission read` and `--web-search false`, and the turn
      text follows `--`, so it is never read as a flag. agent-cli blocks writes and shell commands,
      and file reads stay inside the agent's workspace.
  - Network access by agent-cli's `web_fetch` tool: **pending the user's decision** (see Blocking
    questions).
  - The docs say plainly that agent-cli agents have tools and are not text-only.
- [ ] A turn text too large to pass as one argument (over 100 000 bytes) fails before agent-cli
      starts with `TURN_TOO_LARGE`, and the session is kept.
- [ ] A failed run, a timeout, an interrupt and an output limit behave like the other CLIs: a
      backend error without saving a broken session, and the process group is killed.
- [ ] The docs state:
  - that agent-cli resends the whole chat each turn, so cost grows with chat length;
  - that a chat larger than the model's context fails every turn until the agent's `sessions.json`
    entry is removed;
  - that the turn text is visible to other local users in the process list.

### Unchanged

- [ ] Claude Code and Codex agents, the run path, routing, recovery, `chat`, `init` and `serve`
      behave as before.

### Live acceptance

- [ ] A world with an agent-cli agent runs a message to `done`, then a follow-up.
  - The follow-up resumes the same `chat_id`.
  - That chat's `messages.jsonl` holds both user turns.

## Constraints

- No new dependencies. Core size grows by about 70 lines (the adapter plus a few lines of wiring).
- agent-cli is not modified by this story.

## Non-goals

- Strict text-only agent-cli (it would need a no-tools option in agent-cli).
- Configuring other agent-cli options (temperature, past messages, reasoning effort).
- Other LLM providers of agent-cli (xai, openai-compatible, ollama, azure); added when needed.
- Other CLIs (Copilot, OpenCode, Pi).

## Supersedes

- Living docs whose rules change: `.docs/llm-router.md` (Configuration, Backends, the text-only
  statement, the environment allowlist, the prompt-keeping rule now stated per backend) and
  `README.md` (requirements).
- `req-lighter-sessions.md`'s "`provider` is `claude` or `codex`" becomes "`claude`, `codex` or
  `agent-cli`" (one-line note).

## Blocking questions

- **`web_fetch`.** `--tool-permission read` does not block agent-cli's built-in `web_fetch`.
  agent-cli enables every llm-runtime built-in, and has no flag to turn it off. A model can
  therefore GET any URL, including localhost and LAN hosts, during a turn, and conversation text
  can leave in that URL. The user approved read-only tools as described earlier. That description
  did not include network access, so the user decides:
  - accept it and document it;
  - or have agent-cli first gain an option that turns built-in tools off (llm-runtime already
    supports choosing them).
