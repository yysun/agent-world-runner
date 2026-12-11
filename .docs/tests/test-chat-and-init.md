# E2E: chat and init (live)

> Superseded in part by [req-standalone-runner](../reqs/2026/12/11/req-standalone-runner.md) (2026-12-11): the project is agent-world-runner with its own in-process router, so there is no `router` path, no agent-world-skill checkout and no `world.eval.md`; the config is `agent-world-runner.json`, the state folder `.agent-world-runner/`, the variables `AGENT_WORLD_RUNNER_*`, and `serve` has no API key. The current check is [test-standalone-runner](test-standalone-runner.md).

Uses the Claude subscription (every generated agent is `claude`). Budget: 8 agent turns.

## Preconditions

- `claude auth status` reports a claude.ai subscription login.
- A sibling `agent-world-skill` clone at the tested commit, or `AGENT_WORLD_ROUTER` set.
- Empty scratch folders `<scratch>/handoff-demo` and `<scratch>/fanout-demo`.

## Scenario 1: init a world

- Action: `node <repo>/src/cli.ts init direct-handoff --dir <scratch>/handoff-demo`.
- Expected:
  - It prints the files written and the next commands.
  - `.agent-world/world.json` has `world.id` `handoff-demo` and type `direct-handoff`.
  - `llm-router.json` has both agents on `claude` and an absolute `router` path.
  - `agent-world-eval.js` reports PASS for the folder.
- Action: run the same `init` command again.
- Expected: exit 1 naming the existing file, and no file changed (compare checksums).

## Scenario 2: a two-message chat

- Action: `node <repo>/src/cli.ts chat --world <scratch>/handoff-demo` in a pseudo-terminal
  (`script -q /dev/null …`, or piped input if `script` cannot drive it). Send "Plan a 3-day trip to
  Kyoto in two sentences.", then "Make it a budget trip.", then `/exit`.
- Expected:
  - Each message prints `@sender (claude/…)` and then `@receiver (claude/…)` with `== done ==`.
  - After the second message, `.llm-router/sessions.json` has the same two session ids as after
    the first, and the second answers build on the first.
  - Exit code 0, and no lock file is left.

## Scenario 3: a parallel pattern

- Action: `init multi-agent-fan-out --dir <scratch>/fanout-demo`, then pipe one plain message,
  "Review this plan: ship a login page with email magic links.", into `chat`.
- Expected:
  - `@lead` runs first, then `@qa` and `@security` (in either order), then `@collector`, and
    `== done ==` is printed.
  - Exit 0.
