# Done: standalone-runner

## Summary

llm-router is now **agent-world-runner**. It runs with nothing but this repository and Node.

- **Router:** `src/router/agent-world-router.cjs` is a copy of agent-world-skill's router at commit
  `0bcbe89`, which this project now owns. The runner calls it in-process through a new `route()`
  export. There is no subprocess, no handoff files, no `router` config entry and no
  `AGENT_WORLD_ROUTER`. Its tests moved to `test/agent-world-router.test.cjs`. Three tests that
  checked only the skill's own files were dropped, and one assertion was trimmed.
- **init** no longer writes `world.eval.md`. The init tests now prove each pattern themselves: the 41
  routing cases run against `route()`, and the prompt rules the skill's eval script checked are
  asserted.
- **Name:** package, command, help, errors, `owned_by`, `agent-world-runner.json`,
  `.agent-world-runner/`, and `AGENT_WORLD_RUNNER_DEBUG` / `AGENT_WORLD_RUNNER_TURN_TIMEOUT_MS`.
- **Old worlds:** a world with `llm-router.json` or `.llm-router/` is refused, by every command
  and at `serve` and `chat` startup, with the `mv` that fixes it. After the move, Codex and
  agent-cli agents keep their sessions. Claude agents start fresh, because Claude Code keeps
  sessions by working folder. You chose this over migrating Claude's own data.
- **serve has no API key** (your decision, 2026-12-11). The docs state that any local process or
  Docker container that can reach the port can use your subscriptions and agent-cli keys. The
  Host, localhost-only and content-type checks stay.
- **Core code** (`src/**/*.ts` without templates): 1057 lines, down from 1100. The router copy adds
  1,564 lines that used to live in the skill.

Commits:
- `fdb8cd2`: in-process router copy, its tests, and init without `world.eval.md`.
- `26cecfc`: the rename and the API-key removal.
- `1684f3a`: living doc and README.
- `77216a6`: plan milestones.
- `544ea51`: CR round 1 fixes (startup refusal, prompt checks, superseded notes).
- This note and the ticked REQ are not committed yet (GC).

## Verification

- `npm test`: 168/168 in a clean clone of HEAD with no `agent-world-skill` folder nearby and
  `AGENT_WORLD_ROUTER` unset. Before the CR fixes it was 167/167, also with the skill folder hidden.
- E2E [test-standalone-runner](../../../tests/test-standalone-runner.md), run by hand on `77216a6`
  in that clone with a fake `claude`. All three scenarios passed:
  1. `init` and a run, with no handoff folder;
  2. an old world refused, then working after the two `mv`s, with `sessions.json` unchanged;
  3. `serve` answering with no `Authorization` header and with an arbitrary one.

  `544ea51` changed only startup checks, tests and docs after that run.
- Reviews by an independent subagent:
  - AR passed after two rounds. Round 1 found the Claude-session loss, which you then accepted.
    Round 2 found a contradiction in the REQ, which was fixed as prescribed.
  - CR passed after two rounds.
  - VR passed.

Final VR result:

> **VR result: all 13 acceptance criteria in req-standalone-runner are complete.** I compared each one with the code, the tests, the docs and both CR rounds. The `npm test` 168/168 result and the E2E runs are your evidence; I did not re-run them. Two criteria rest on reading the code with no direct test; both are flagged below.
>
> **No dependency on agent-world-skill**
> 1. **init, run, chat and serve work with no skill checkout: complete.** `findRouter` is gone from `src/init.ts`, and `src/router-client.ts` imports `./router/agent-world-router.cjs`. Your 168/168 clean clone had no sibling and no `AGENT_WORLD_ROUTER`, and E2E scenarios 1 and 3 passed.
> 2. **In-process routing, no handoff files, same failure messages: complete.** `router-client.ts` calls `route()` with no subprocess; E2E 1 found no `.agent-world/handoffs/`. Errors still read `router failed: <message>`, and CR round 1 confirmed this is the same text as before. Test: "a router failure exits 1 and says the message was not sent" (`test/runner.test.ts:139`).
> 3. **A `router` entry is ignored: complete, by reading the code only.** `src/config.ts` never reads `raw.router`, and `Config` has no `router` field. No test feeds a config that still has `router`. The living doc says so at line 153.
> 4. **`npm test` passes alone and the router's tests prove routing is unchanged: complete.** The copy matches skill `0bcbe89` apart from its header and the added `route()`. The tests moved with only the router path changed and the planned drops; `npm test` includes `test/*.test.cjs`.
> 5. **No doc tells users to clone the skill or set a router path; the copy's origin is stated once: complete.** README line 25 says "Nothing else needs to be cloned", and the living doc gives the `0bcbe89` provenance at lines 11-13. Older specs carry superseded notes (544ea51).
> 6. **init writes no `world.eval.md`: complete.** `evalContract` is gone, the init test asserts the file is absent, and E2E 1 confirmed it.
>
> **Name**
> 7. **Package, command, help, errors and `owned_by` renamed: complete.** `package.json` name and bin, the usage text in `src/cli.ts`, `owned_by` at `src/server.ts:71`, and the codex `clientInfo`. Tests cover the help text and `owned_by`.
> 8. **Environment variables renamed: complete.** `src/run-world.ts:27,39`.
> 9. **serve has no API key, the exposure is documented, the other checks stay: complete.** Test "requests are checked for host, route, content type, model and body; any Authorization is ignored" (`server.test.ts:265`). The startup warning is gone and E2E 3 saw none. The living doc states the exposure at lines 77-79.
> 10. **Living doc renamed with a "renamed from" line: complete.** `.docs/agent-world-runner.md:3`.
> 11. **New config and state names, old ones refused with the `mv` and the Claude note: complete.**
>     - The config check is at `config.ts:32-34`; `refuseOldState` is called from `openState`, serve startup and chat startup.
>     - Tests: `runner.test.ts:311` and `server.test.ts:358`.
>     - E2E 2 showed the refusal, then success after both moves with `sessions.json` byte-identical.
>     - Docs: lines 262-279.
>     - The Claude fresh start is documented only. E2E 2's fake `claude` cannot show it, which the spec says.
>
> **Unchanged**
> 12. **`world.json` routing behaves the same: complete.** The verbatim router tests and the 41 init routing cases now run through `route()`. The one behaviour difference comes from the newer router copy (`0bcbe89` vs the old `eca0139` pin) and is documented at lines 38-39.
> 13. **Providers, sessions, locking, recovery and the endpoint unchanged apart from names and the key: complete.** The existing suites pass with only renames, apart from the API-key test.
>
> **Review state:** CR round 2 passed with no major findings.
>
> VR passed: all acceptance criteria complete

## Notes

- **Your local `examples/debate` must be moved once.** Its gitignored `.llm-router/` state is still
  there, so the example is refused until you run `mv .llm-router .agent-world-runner` in
  `examples/debate`. The config there was already renamed in the repository.
- **The folder on disk is still `~/Documents/Projects/llm-router`.** Renaming it is left to you
  (non-goal). Claude Code's memory for this project is keyed to that path.
- **Not live-tested:** no real `claude`, `codex` or `agent-cli` run was made for this story. All
  backend runs used fakes. The Claude fresh start after the move follows from how Claude Code keeps
  sessions, and it is documented, not observed.
- **The fork is now separate.** Later router changes in agent-world-skill do not reach this project,
  and the reverse is also true. The skill-trim story decides the skill's side.
- **Possible later subtraction:** the router copy still has its command line, kept only because its
  tests drive it. Moving those tests to `route()` would let it go.
