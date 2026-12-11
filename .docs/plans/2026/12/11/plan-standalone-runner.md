# Plan: standalone agent-world-runner

Requirement: [req-standalone-runner](../../../../reqs/2026/12/11/req-standalone-runner.md)

Story Git base: `8b94c6f`

## Outcome

The runner routes in-process with its own copy of the agent-world router, needs no
agent-world-skill checkout, and is named agent-world-runner everywhere users see it.

## Decisions

- **Source of the copy:** agent-world-skill commit `0bcbe89` (the router's latest change, newer than
  the `eca0139` the docs pin). The router is copied verbatim as `src/router/agent-world-router.cjs`
  (`.cjs` because this package is `"type": "module"`). It gets one addition: an exported
  `route({configPath, statePath, command, turnId, actionId, content})` that calls the existing
  `withStatePath` + `loadConfig` + `executeRouterCommand`, exactly as `runFileRequest` does, but
  returns the result instead of writing a file.
- **The router's CLI stays in the copy.** Its 1,700-line test suite drives the router through that
  CLI, so keeping it lets the tests move verbatim and prove routing is unchanged. The runner never
  calls it. Removing the CLI is a later subtraction, after the tests call `route` directly.
- **Router tests:** copied as `test/agent-world-router.test.cjs`. Only the path to the router
  changes. Three tests that check only the skill's own files are dropped with a one-line note:
  "contextScope accepts only global and agent…" (`world.schema.json`), "all ten built-in patterns
  assign valid context scopes…" (`init-agent-world.md`), and "the schema enum and the router pattern
  list do not drift apart" (ajv). "existing coherent worlds keep loading…" loses only its
  `world.example.json` assertion. `npm test` runs `test/*.test.cjs` too.
- **Routing proof for `init`'s patterns:** the 41 routing `cases` in `src/templates/patterns.ts` stop
  going to `world.eval.md`. `test/init.test.ts` runs them against `route` instead, so the proof the
  skill's eval script gave is kept.
- **`route` is strict about paths:** it requires absolute `configPath` and `statePath` and throws
  otherwise. The router's cwd and `AGENT_WORLD_*` defaults can then never apply in-process.
- **Router client:** `createRouterClient(world)` keeps its async methods (`user`, `completeTurn`,
  `completeAction`, `reset`, `state`), so `runner.ts` is unchanged. Each call runs `route`
  synchronously. A thrown error becomes `RouterError('router failed: <message>')`, which is the
  same text users see today. `route` is synchronous, so calls cannot interleave, and the serial
  chain and the handoff files go away.
- **Config:** `router` is dropped from `Config` and is ignored if a config still has it.
  `AGENT_WORLD_ROUTER` is no longer read.
- **Old worlds:** `loadConfig` throws when `agent-world-runner.json` is missing but
  `llm-router.json` exists. `openState` throws when `.agent-world-runner/` is missing but
  `.llm-router/` exists. Both errors name the `mv` command.
- **API key removed:** `apiKey` goes from `ServeOptions`, `src/server.ts`, `src/cli.ts` and the
  server tests. The missing-key warning goes too. The 401 test becomes "a request with any or no
  Authorization header is served".
- **Claude memory after the move:** no code. The old-folder error and the docs say Claude agents
  start fresh.

## Phased Tasks

### 1. Routing runs in-process from this repository

- [x] Copy `agent-world-router.js` from skill `0bcbe89` to `src/router/agent-world-router.cjs`. Add
      `route` to its exports and a header line naming the source commit and that this project owns
      the copy.
- [x] Copy `tests/agent-world-router.test.js` to `test/agent-world-router.test.cjs`. Point it at the
      copy and drop the three skill-file tests with a note. Add `test/*.test.cjs` to `npm test`.
- [x] Rewrite `src/router-client.ts` around `route`. Remove the `router` path from `src/config.ts`,
      `src/run-world.ts` and `src/init.ts` (`findRouter`), along with `AGENT_WORLD_ROUTER`.
- [x] Tests: `test/helpers.ts` stops setting `config.router`. `test/runner.test.ts:133` and `:307`
      use the client (`client.state()`) instead of a router path. `test/init.test.ts` drops its
      schema/ajv, eval-script, `config.router` and `AGENT_WORLD_ROUTER` checks. `test/fixtures/fanout`
      loses its `router` entry. The router-failure test in
      `test/runner.test.ts` uses a corrupt `agent-world-state.json` instead of
      `fixtures/failing-router.js`, which is deleted. Its assertion stays "router failed … not sent".
- [x] `init` stops writing `world.eval.md` (`src/init.ts`). `evalContract` and the `note` fields go,
      and `cases` stay for the init test.
- [x] Milestone commit: `fdb8cd2` (npm test 166/166 with the skill folder hidden).

### 2. The project is named agent-world-runner

- [x] Rename in `package.json` (name, bin, description), `src/` (help, usage, notices, errors,
      `owned_by`, codex `clientInfo`, comments), `test/` (including the `owned_by` assertion and
      `LLM_ROUTER_API_KEY` in `server.test.ts`), `.gitignore` (add `.agent-world-runner/`, keep
      `.llm-router/`), `examples/debate/llm-router.json` and `test/fixtures/fanout/llm-router.json`
      → `agent-world-runner.json`. `makeWorld`'s copy filter excludes both state folder names.
- [x] Config file `agent-world-runner.json`, state folder `.agent-world-runner/`, environment
      variables `AGENT_WORLD_RUNNER_DEBUG|TURN_TIMEOUT_MS`. Add the old-name refusals for the config
      file and the state folder, each with a test.
- [x] Remove the `serve` API key (`src/server.ts`, `src/cli.ts`, `test/server.test.ts`). The serve
      test that waited for the missing-key warning (`test/server.test.ts:349`) waits for the
      `serving … at` line instead.
- [x] Milestone commit: `26cecfc` (npm test 167/167 with the skill folder hidden).

### 3. Docs describe the standalone runner

- [x] `git mv .docs/llm-router.md .docs/agent-world-runner.md`. Add the "renamed from llm-router"
      line. Record that the copied router (`0bcbe89`) adds one behaviour over the previously pinned
      `eca0139`: a stop token does not complete a run that has a pending routing error. Remove the
      router setup, the pinned skill commit, the `router` field and the eval file. Add the
      copied-router provenance line and the two `mv` commands, noting that Claude agents start fresh
      afterwards. Replace the API-key text with the exposure statement from the REQ.
- [x] `README.md`: new name. Requirements no longer list agent-world-skill.
- [x] Docs commit: `1684f3a`.

### 4. Review fixes (CR round 1)

- [x] Mark the 2026-12-08 reqs and E2E specs that describe the router path, the skill checkout,
      `world.eval.md` or the API key as superseded in part.
- [x] `test/init.test.ts` also checks what the skill's eval script checked in prompts: paragraph-start
      @mentions, no direct tool use, and the stop token on every final node.
- [x] `serve` and `chat` refuse at startup a world whose state folder still has the old name
      (`refuseOldState` in `src/state.ts`), with a test that also covers the command line's exit 1.
- [x] The router-failure test checks the reason text (the corrupt state's JSON error).

## Validation

- `npm test`, run with the sibling `agent-world-skill` folder hidden (`AGENT_WORLD_ROUTER` unset), so
  any leftover dependency fails.
- `grep -rn "agent-world-skill\|llm-router\|LLM_ROUTER" src test README.md package.json
  .docs/agent-world-runner.md` shows only the provenance and migration lines.
- By hand, with the sibling folder hidden: `init` a world, run one message on a fake `claude`, and
  confirm that no `.agent-world/handoffs/` folder is created.

## Risks

- **Module-global state in the router (`activeStatePath`).** `withStatePath` sets and restores it
  synchronously, and `route` never awaits, so two worlds served at once cannot see each other's
  path.
- **One-way change:** existing worlds stop opening until they are moved. The user approved this, and
  the error names the fix.
- **The fork drifts from the skill.** This is accepted (the runner owns the format). The skill-trim
  story decides the skill's side.
