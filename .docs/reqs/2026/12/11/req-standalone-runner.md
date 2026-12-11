# REQ: standalone agent-world-runner

## Problem

llm-router cannot run on its own. Every run spawns agent-world-skill's router
(`skills/agent-world/scripts/agent-world-router.js`). llm-router finds it through `"router"` in
`llm-router.json`, `AGENT_WORLD_ROUTER`, or a sibling `../agent-world-skill` clone. The test suite
also needs that sibling clone. `init` writes a `world.eval.md` that only the skill's eval script
reads, and the docs pin a tested skill commit. Any change to the skill's router can break this
project, and nobody can use it without cloning a second repository.

The name is also wrong. "llm-router" suggests a tool that picks a model per request. This project
does something else: it runs each agent's turn of an agent-world workflow. The user decided on
2026-12-11 that it becomes a standalone `agent-world-runner` with no dependency on
agent-world-skill. Trimming the skill is a separate, later story.

## Outcome

A user with only this repository and Node can create a world, chat with it, run it and serve it.
Routing behaves exactly as it does today with the skill's router. The project, its command and
its docs are called agent-world-runner.

## Acceptance criteria

### No dependency on agent-world-skill

- [ ] `init`, a one-shot run, `chat` and `serve` work in a checkout with no `agent-world-skill`
      folder nearby and no `AGENT_WORLD_ROUTER` set. Routing comes from code in this repository.
- [ ] The runner calls the routing code in-process: no router subprocess, and no request or result
      files under `.agent-world/handoffs/`. Router failures still stop the run with the same
      messages users see today (configuration errors, unreadable world, unknown agent).
- [ ] A world's config no longer needs a `router` entry. A `router` entry that is still present is
      ignored.
- [ ] `npm test` passes with no `agent-world-skill` folder present. The router's own tests run in
      this repository and prove that routing behaviour is unchanged.
- [ ] No source file, test, README or living doc tells the user to clone agent-world-skill or to set
      a router path. The docs say once where the routing code came from (the skill commit) and that
      this project now owns its copy.
- [ ] `init` no longer writes `world.eval.md`, and writes nothing else that only agent-world-skill's
      tools use.

### Name

- [ ] The package, the command, the help text, the notices and errors, and the endpoint's
      `owned_by` say `agent-world-runner`, not `llm-router`.
- [ ] The environment variables become `AGENT_WORLD_RUNNER_DEBUG` and
      `AGENT_WORLD_RUNNER_TURN_TIMEOUT_MS`.
- [ ] `serve` has no API key: requests need no `Authorization` header, and one that is sent is
      ignored. The startup warning about a missing key is gone. The docs say plainly that any local
      process, or any Docker container that reaches `host.docker.internal`, can run the served worlds
      on the user's subscriptions and agent-cli API keys. The `Host`, localhost-only and content-type
      checks stay.
- [ ] The living doc `.docs/llm-router.md` becomes `.docs/agent-world-runner.md`, with one line
      saying it was renamed from llm-router.
- [ ] The world config is `agent-world-runner.json` and the runner's state folder is
      `.agent-world-runner/`. A world that still has only `llm-router.json` or `.llm-router/` is
      refused with an error naming the one-time `mv` that fixes it. The docs give both `mv` commands.
      After the move, Codex and agent-cli agents keep their sessions. Claude agents start fresh
      with the notice `@<agent> lost its earlier memory`, because Claude Code files sessions by
      working folder and that folder moved. The docs and the error say so.

### Unchanged

- [ ] A `world.json` that runs today runs the same way after the change: same agents, same
      routing, same stop and block behaviour.
- [ ] Providers (claude, codex, agent-cli), sessions, locking, recovery and the OpenAI-compatible
      endpoint behave as they do today, except that the endpoint has no API key. Only their names
      change.

## Constraints

- Routing must behave exactly as before. The copied router's own tests are the evidence, and they
  move without being weakened.
- `world.json` stays readable by both projects on the day of the split. After that the runner owns
  its copy of the format and may change it.
- Renaming the config file and the state folder is a one-way change for existing worlds. The user
  approved the one-time `mv` migration with no fallback on 2026-12-11.

## Non-goals

- Trimming agent-world-skill. That is a separate story.
- Keeping the copied router in sync with later changes in the skill.
- New routing features, Studio, host actions, or an eval command.
- Renaming the folder on disk. The user renames `~/Documents/Projects/llm-router` after delivery.

## Supersedes and changes

- Changes the rules in the living doc `.docs/llm-router.md` (router setup, config file, state
  folder, name), which is renamed as above.
- Supersedes the API-key criterion of `req-openai-endpoint` (`LLM_ROUTER_API_KEY` → 401).
- Marks in part superseded: the 2026-12-08 reqs (`llm-router-runner`, `chat-and-init`,
  `openai-endpoint`, `agent-cli-provider`) and E2E specs (`test-llm-router-runner`,
  `test-chat-and-init`, `test-openai-endpoint`, `test-lighter-sessions`), which describe the router
  path, the skill checkout, `world.eval.md` or the API key.
- Earlier story records that describe the router dependency (`req-llm-router-runner`,
  `req-chat-and-init`) stay as history.

## Decisions (user, 2026-12-11)

- **Router:** copy `agent-world-router.js` and its tests from a pinned skill commit and call it
  in-process (not the recommended subprocess option).
- **Existing worlds:** new names only, with a one-time documented `mv`. No fallback to old names.
- **`world.eval.md`:** `init` stops writing it.
- **`world.json` format:** the runner owns its copy after the split.
- **Claude memory after the move:** accepted. Claude agents in existing worlds start fresh.
- **API key:** removed from `serve`. The user chose this after being told it is the only check
  against other local processes and Docker containers using their subscriptions and API keys.
