# REQ: interactive chat and workflow scaffolding

> Superseded in part by [req-standalone-runner](../11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key.

## Problem

Trying a world with llm-router takes two separate setups the user wants to skip:

- **Conversing.** Each `llm-router "<message>"` is one process run. A conversation means retyping the
  command for every message, and Ctrl-C ends the whole command. The OpenAI endpoint needs a chat UI.
  The one local agent client tried, `../agent-cli`, cannot use it: it only accepts answers given
  through its own `final_answer` tool.
- **Creating a world.** A runnable world needs `.agent-world/world.json`, one prompt per agent and
  `llm-router.json`. agent-world-skill describes ten canonical workflow patterns, but creates them
  only through an LLM-driven `init` flow or its Studio editor. Neither writes `llm-router.json`.

## Outcome

- **`llm-router chat`** opens a terminal conversation with a world. Each line typed is one message,
  run exactly as the command line runs it.
- **`llm-router init <pattern>`** writes a complete, runnable world for one of the ten canonical
  patterns. The world follows agent-world-skill's conventions and comes with `llm-router.json`, so
  `llm-router chat` can use it right away.

## Acceptance criteria

### Chat

- [x] `llm-router chat [--world <dir>]` reads messages line by line and runs each one through the
      same run path as `llm-router "<message>"`: router, sessions, saved-turn recovery and host-action
      denial. Agent messages print as each agent finishes.
- [x] A follow-up message continues the same agent sessions; each agent receives only messages it
      has not seen.
- [x] Ctrl-C during a run stops that run (unfinished turns are kept for the next message) and
      returns to the prompt; a second Ctrl-C while that run is still stopping exits at once (130).
      Ctrl-C on a partly typed line clears it. Ctrl-C or Ctrl-D at an empty prompt, or `/exit`,
      ends the chat with exit code 0 after releasing the world.
- [x] `/reset` does what `--reset` does (clears router run state and saved turns, keeps sessions);
      `/help` lists the commands. Any other line starting with `/` is refused with a hint and never
      sent to the world.
- [x] The world's run lock is held only while a message runs, so a `serve` or command-line run can
      use the world between messages. A message sent while another process holds the lock is
      refused with a clear message, and the chat continues.
- [x] A blocked run, an error or a refused message leaves the chat running and prints the reason.
      Piped input (not a terminal) runs every line in order and then exits with code 0. A world
      that fails to load is reported at startup with exit 1; extra words after `chat` are a usage
      error.

### Init

- [x] `llm-router init <pattern> [--dir <dir>]` accepts the ten canonical pattern ids (`broadcast`,
      `free-mention`, `direct-handoff`, `multi-agent-fan-out`, `fan-in-collector`,
      `sequential-pipeline`, `intent-router`, `fsm-state-token`, `debate-ping-pong-loop`,
      `orchestrator-worker`). Without a valid pattern it lists them with one-line descriptions and
      exits 1.
- [x] It writes `.agent-world/world.json`, `.agent-world/prompts/<agent>.md` for every agent,
      `.agent-world/world.eval.md`, and `llm-router.json`. These follow agent-world-skill's init
      conventions for that pattern: agents, context scopes, `parallelDispatch`, prompt rules and stop
      token. One departure: prompts do not invite host actions, because llm-router denies them.
      At least one agent of every pattern ends the run with the stop token.
- [x] Every generated world passes agent-world-skill's schema validation and its deterministic eval
      script, `agent-world-eval.js`, against the generated `world.eval.md`. The eval contract covers
      the pattern's required routing cases that the eval harness can express. The harness cannot
      complete parallel batch turns, so a join running after all its lanes is covered by
      llm-router tests instead, and the contract says so.
- [x] A plain message, with no `@mention`, typed into `llm-router chat` runs every generated pattern
      to `done` when each agent follows its prompt. The test uses scripted replies.
- [x] `llm-router.json` maps every agent to the `claude` provider. It points `router` at the
      router found from `AGENT_WORLD_ROUTER` or a sibling `agent-world-skill` clone; if neither is
      found, it says so and tells the user how to set it.
- [x] `init` never overwrites. If `.agent-world/` or `llm-router.json` already exists, it writes
      nothing, names the existing path and exits 1.
- [x] `world.id` is the target folder's name in kebab-case (`world` if that is empty). The
      generated world is listed by `llm-router serve` under that id.

### Command words

- [x] A first word (the first argument that is not an option, wherever `--world` sits) of `serve`,
      `chat`, `init` or `help` always selects that command. A message that is one word, one letter away
      (two when both the word and the command have five letters or more; user decision 2026-12-08,
      replacing "one or two letters") from `serve`, `chat`, `init` or `reset` (for example `server`, `chats`, `int`,
      `reset`),
      or such a word followed only by options or a pattern id, is refused with a "did you mean"
      hint (`--reset` for reset) and never sent to a world. Unquoted multi-word messages whose
      first word only resembles a command still run (`llm-router what is a monorepo`). A message
      that starts with a command word must be quoted (`llm-router "serve me a plan"`).
      `--help` and `help` list every command.

### Hand-off visibility (added at the user's request during AR)

- [x] When a run settles with no final answer, no block and no error, the user gets a notice in
      the command line, chat and `serve`'s reply text. This happens when the router has nothing
      pending, for example because an agent's reply mentioned no one who could run. The notice is
      `run ended without a final answer: the last reply, from @<agent>, started no further turn (or a join is waiting for a lane that never ran)`
      (suffix adopted in AR round 3).
      The exit code stays 0.
- [x] The command line and chat print `… @<agent> (<provider>[/<model>]) is working` on stderr
      when each turn starts, so a long wait shows who is busy. `serve` does not add it to replies.
- [x] The existing per-turn timeout (`LLM_ROUTER_TURN_TIMEOUT_MS`, default 10 minutes) stays as it
      is. A hung agent still ends its run with a `TIMEOUT` error, and the turn is kept for the next
      message. No timer is added for hand-offs: the router reports a missed hand-off at once.

### Live acceptance

- [x] `init` creates a world, and `llm-router chat` holds a two-message conversation with it on
      real backends. The second message continues the first message's sessions.
- [x] A generated parallel pattern (`multi-agent-fan-out`) runs one plain message to `done` on real
      backends.

## Constraints

- No new dependencies. agent-world-skill is used only through its scripts and files (router, eval
  script, schema); none of its code is imported or changed.
- The existing `llm-router "<message>"`, `--reset` and `serve` behaviour and exit codes stay
  unchanged, apart from the command-word rule above. That rule replaces the `serve` rule added in
  `f196327` (`serve` followed by words was a message); `init <pattern>` needs a word after the
  command. The hand-off notices add stderr lines to existing commands (approved by the user).
- The chat loop is about 120 lines or less of runtime code. Pattern templates are data, counted
  separately in `npm run size`.

## Non-goals

- `custom-dag`, graph editing or a DAG spec language (agent-world-skill's Studio edits worlds).
- Choosing a provider or model per agent in `init`; the user edits `llm-router.json`.
- Chat history, multiple conversations or command-line editing beyond what the terminal gives.
- Making `../agent-cli` work with the endpoint.

## Supersedes / living docs

- Partly supersedes `req-llm-router-runner.md`'s non-goal "Editing worlds (agent-world-skill's
  Studio does that)": `init` creates worlds from canonical templates. Editing them is still out of
  scope. A one-line note goes there.
- Changes living doc `.docs/llm-router.md` (new "Chat" and "Creating a world" sections) and
  `README.md`.

## Blocking questions

None. The user chose an interactive chat loop, pattern templates and full RPD.
