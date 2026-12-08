# REQ: interactive chat and workflow scaffolding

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

- [ ] `llm-router chat [--world <dir>]` reads messages line by line and runs each one through the
      same run path as `llm-router "<message>"`: router, sessions, saved-turn recovery and host-action
      denial. Agent messages print as each agent finishes.
- [ ] A follow-up message continues the same agent sessions; each agent receives only messages it
      has not seen.
- [ ] Ctrl-C during a run stops that run (unfinished turns are kept for the next message) and
      returns to the prompt. Ctrl-C or Ctrl-D at an empty prompt, or `/exit`, ends the chat with
      exit code 0.
- [ ] `/reset` does what `--reset` does (clears router run state and saved turns, keeps sessions);
      `/help` lists the commands. Any other line starting with `/` is refused with a hint and never
      sent to the world.
- [ ] The world's run lock is held only while a message runs, so a `serve` or command-line run can
      use the world between messages. A message sent while another process holds the lock is
      refused with a clear message, and the chat continues.
- [ ] A blocked run, an error or a refused message leaves the chat running and prints the reason.
      Piped input (not a terminal) runs every line in order and then exits with code 0.

### Init

- [ ] `llm-router init <pattern> [--dir <dir>]` accepts the ten canonical pattern ids (`broadcast`,
      `free-mention`, `direct-handoff`, `multi-agent-fan-out`, `fan-in-collector`,
      `sequential-pipeline`, `intent-router`, `fsm-state-token`, `debate-ping-pong-loop`,
      `orchestrator-worker`). Without a valid pattern it lists them with one-line descriptions and
      exits 1.
- [ ] It writes `.agent-world/world.json`, `.agent-world/prompts/<agent>.md` for every agent,
      `.agent-world/world.eval.md`, and `llm-router.json`. These follow agent-world-skill's init
      conventions for that pattern: agents, context scopes, `parallelDispatch`, prompt rules and stop
      token.
- [ ] Every generated world passes agent-world-skill's schema validation and its deterministic eval
      script, `agent-world-eval.js`, against the generated `world.eval.md`. The eval contract covers
      that pattern's required routing cases.
- [ ] `llm-router.json` maps every agent to the `claude` provider. It points `router` at the
      router found from `AGENT_WORLD_ROUTER` or a sibling `agent-world-skill` clone; if neither is
      found, it says so and tells the user how to set it.
- [ ] `init` never overwrites. If `.agent-world/world.json`, `.agent-world/prompts/` or
      `llm-router.json` already exists, it writes nothing, names the existing file and exits 1.
- [ ] `world.id` is the target folder's name in kebab-case. The generated world is listed by
      `llm-router serve` under that id.

### Command words

- [ ] A first argument of `serve`, `chat` or `init` always selects that command. A first argument
      that is a single word one or two letters away from a command, or from `--reset` without the
      dashes (for example `server`, `chats`, `int`), is refused with a "did you mean" hint and never
      sent to a world. A message that starts with a command word must be quoted
      (`llm-router "serve me a plan"`). `--help` lists every command.

### Live acceptance

- [ ] `init` creates a world, and `llm-router chat` holds a two-message conversation with it on
      real backends. The second message continues the first message's sessions.

## Constraints

- No new dependencies. agent-world-skill is used only through its scripts and files (router, eval
  script, schema); none of its code is imported or changed.
- The existing `llm-router "<message>"`, `--reset` and `serve` behaviour and exit codes stay
  unchanged, apart from the command-word rule above. That rule replaces the `serve` rule added in
  `f196327` (`serve` followed by words was a message); `init <pattern>` needs a word after the
  command.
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
