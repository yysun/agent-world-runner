# Done: llm-router runner

## Summary

- New zero-dependency Node command (`node src/cli.ts "<message>"`) that runs an agent-world-skill
  world: agent-world-skill's router (unchanged, via its file interface, commit `07a5415`) decides who
  speaks next; llm-router executes each turn on the agent's backend session.
- Backends: Claude Code (claude.ai subscription only), `codex app-server` (ChatGPT login only), and
  Ollama's OpenAI-compatible endpoint; all text-only, CLIs with an allowlisted environment.
- Agents keep memory in their backend sessions; a continued session receives only messages it has
  not seen, always the routing message, never its own messages. Lost sessions restart with full
  context and a notice; changed provider, model or system prompt starts a new session.
- Reliability: every router instruction is saved in `.llm-router/inflight/` until completed, so a
  failed or interrupted run is finished by the next one; stale saved turns are dropped; `--reset`
  clears run state and keeps sessions; a run lock prevents concurrent runs; host actions are denied.
- Example world `examples/debate/` (pro on Claude, con on Codex, judge on Ollama), living doc
  `.docs/llm-router.md`, README.

## Verification

- Phase 1 probes: Claude `--resume` and Codex `thread/resume` both recall facts across processes;
  missing-session error shapes recorded and used for session-loss detection.
- AR passed (round 3), CR passed (round 2), both by independent reviewers. CR round 1 found the
  multi-line `claude auth status` parsing bug before any live run.
- TT: `npm test` 29/29 pass (prompt, runner integration against the real router, adapters with fake
  CLIs and a fake Ollama server). Source 646 lines.
- ET (live): debate end to end across Claude Sonnet 5.5, Codex gpt-6.2-sol and Ollama gemma4:e4b in
  28.7 s; follow-up reused all three session ids and sent pro only the new message; a deleted Ollama
  history recovered with the lost-memory notice. 9 agent turns.

### Final VR result

## VR report: llm-router runner (round 1, new reviewer)

**Result:** all 15 acceptance criteria and all 4 constraints are complete. I checked all 15 boxes in `/Users/esun/Documents/Projects/llm-router/.docs/reqs/2026/12/08/req-llm-router-runner.md`. That checkbox edit is my only repository change, and it is not committed.

**What I checked:**
- **Tests:** `npm test` passes 29/29 (Node 22.23.4).
- **Code is the tested code:** the working tree was clean at 72994cd before my edit. The live end-to-end runs started at 12:18:44, after db10832 was committed at 12:18:35, so they exercised the current code. 72994cd changes only the plan.
- **Router is unchanged:** agent-world-skill is at `07a5415` with a clean working tree.
- **Live E2E world matches the example:** the E2E folder's `.agent-world` is identical to `examples/debate/.agent-world` (handoffs and state excluded).
- **Offline CLI checks I added:** these use a fake `claude` binary plus the real router, in `/private/tmp/claude-1227099725/s/792996557660/scratchpad/vr-sigint/`. No real CLI or Ollama call was made.
  - SIGINT during con's turn: exit 1, `inflight/turn_0005.json` kept, no backend process left, lock released.
  - The next run printed "finishing 1 saved turn(s)", finished the old run to `done`, then ran the new message. Exit 0, transcript in order.
  - A lock held by a live pid: refused with "another llm-router run (pid …) is using this world", exit 1.
  - A `console` login with `ANTHROPIC_API_KEY` set: "turn turn_0010 of @pro: CLAUDE_SUBSCRIPTION_REQUIRED", exit 1, turn saved.
  - `--reset` cleared `inflight/` with exit 0.

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | Message goes to the router via its file interface; result types followed until done / blocked / idle with nothing awaited | complete | `src/router-client.ts:22` runs `node <router> file --request … --result …` with `AGENT_WORLD_*` removed (l.20). `src/runner.ts:31-49` handles instruction, batch, host_action, done, blocked and idle (idle with turns the runner does not hold → exit 1). Test "debate runs to done"; live scenarios 1–3 |
| 2 | Backend and model come from config; world and router unchanged; every agent checked before any call | complete | `src/config.ts:18-35` only reads `world.json`. Config is loaded at `src/cli.ts:29`, before the lock, router or adapters. Test "every world agent must be configured; display names map to ids". agent-world-skill clean at 07a5415 |
| 3 | Claude runs only with a claude.ai login; any other login is a clear error and no API-billed call | complete | `src/adapters/claude.ts:33-43`: `auth status` must report `claude.ai` + `firstParty` before generating; `forceLoginMethod: claudeai`. Env allowlist at `src/adapters/common.ts:13-17` keeps `ANTHROPIC_API_KEY` out. Tests "non-subscription login is refused before any generation call" (no generation marker) and `KEY=none`; my CLI check; live runs passed the real multi-line auth output |
| 4 | Codex runs only via `codex app-server` with a ChatGPT login | complete | `src/adapters/codex.ts:9,61-62`, `forced_login_method: chatgpt`. Tests "a non-ChatGPT account is refused" and "a ChatGPT login starts and resumes threads" (the fake reports an API-key account if `OPENAI_API_KEY` leaks) |
| 5 | Ollama uses the OpenAI-compatible chat endpoint | complete | `src/adapters/ollama.ts:21-26` `POST {base}/chat/completions`. Ollama adapter test; live judge on gemma4:e4b |
| 6 | Text-only: no tools on any backend | complete | Claude: `--tools ""`, strict empty MCP, safe-mode; `init` with tools or MCP fails; `tool_use` fails (`claude.ts:10-12,54,61`). Codex: tool features disabled and checked via `config/read`, web search off, MCP disabled and checked, tool items fail, server requests refused (`codex.ts:6-10,47,50,64-80`). Ollama: no tools sent. Tests "init listing tools fails" and "a tool item fails the turn"; live `init` / config checks passed |
| 7 | First turn starts a session with the system prompt; later turns, runs and invocations continue it by stored id; changed provider, model or prompt starts a new one | complete | Session start with prompt: `claude.ts:49-50`, `codex.ts:70-75`, `ollama.ts:16-19`. Persistence and change detection: `runner.ts:82-85,103-104`. Tests "follow-up continues the same sessions", "changed system prompt", "changed model". Live: scenario 2 debug shows the same ids as `sessions-s1.json` (pro d46b00d6, con 01a256aa, judge 18b5dfd7) |
| 8 | Continued session gets only unseen messages, always the routing message, plus workflow step and allowed next agents; own messages not resent | complete | `src/prompt.ts:13-24`; seen keys recorded only after success (`runner.ts:92`). `test/prompt.test.ts` (3 cases); runner follow-up test. Live `s2.err`: pro received only message_0005; judge received 0005–0007 and not its own 0004 |
| 9 | Lost session restarts with full context (own messages included) and a notice; other failures keep the session | complete | Lost-session detection `claude.ts:68`, `codex.ts:73`, `ollama.ts:17`; retry with full context `runner.ts:96-101`, `prompt.ts:13`. Tests "a lost session restarts…", "a new session gets the whole scoped context, own messages included", "…another backend failure keeps the session", adapter missing-session tests. Live `s3.err` shows the notice; judge 18b5dfd7 → f7947e0a; done |
| 10 | Batch turns run in parallel; one agent's turns never overlap | complete | `runner.ts:25-29,55,69`. Test "batch turns run in parallel…" (maxActive 2, no same-agent overlap; the plan records it fails when the lock is removed) |
| 11 | `host_action` answered `denied`, notice names agent and action, run continues, no host work | complete | `runner.ts:14,35-39`. Test "a host action is denied, the run continues, and a follow-up runs normally" |
| 12 | `blocked` prints code and reason, exits non-zero; `done` prints final content, exits 0 | complete | `runner.ts:40-41,141`, `cli.ts:44,61`. Test "an off-edge handoff is blocked with exit code 2"; live `== done ==` output |
| 13 | Failure: clear error, non-zero exit, no completion for the failed turn; unfinished turns finished first on the next run; stale saved turns dropped with notice; `--reset` keeps sessions | complete | `runner.ts:58-78,111-141`, `cli.ts:34-38`. Tests: backend failure (serial and parallel worlds), saved answer completed without a new backend call, stale saved turn dropped, router failure exits 1, `--reset` keeps sessions. Interruption: my SIGINT check above |
| 14 | Second run while one is active is refused with a clear message | complete | `src/state.ts:37-55` (hard-link lock, dead holder replaced). Test "the run lock refuses a second run…"; my CLI check |
| 15 | Live: debate world reaches `done` across Claude, Codex and Ollama; follow-up reuses session ids | complete | Router state: run_0001 has pro, con and judge messages, judge ends with the stop token, `done: true`. `sessions-s1.json` has one session each for claude, codex and ollama. `s2.out` shows labels `claude/claude-sonnet-5-5`, `codex/gpt-6.2-sol`, `ollama/gemma4:e4b` and `== done ==`; `s2.err` shows unchanged ids |
| C1 | Lightweight: no runtime dependencies; about 600 lines or less | met | `package.json` has no dependencies. Source is 646 lines (10 files), inside the plan's 600–700 band and the 700 hard limit |
| C2 | Router used only through its file interface; not imported or modified | met | Every runner call, including `state` and `reset`, goes through `file` (`router-client.ts`); nothing in `src` imports or requires the router; 07a5415 clean |
| C3 | No network listener | met | No `createServer` or `listen` in `src`; Codex uses `--listen stdio://` |
| C4 | Errors do not dump raw backend stderr | met | `common.ts:26-33` reads backend stderr only to count bytes; errors are short codes. Router stderr is cut to its JSON `error` field or the first line, at most 300 characters |

**Plan (AP) tasks:** every task in Phases 1–4 is checked and evidenced. Probes are recorded, the source files exist, every listed test exists, and `examples/debate`, `.docs/llm-router.md`, `README.md` and the E2E spec are present.

**Gaps that do not block:**
- The plan lists a stale-turn test for a turn that was "already completed". Only the outside-reset case is tested, but `runner.ts:115` (pending-status filter) covers both.
- Scenario 1 stdout and the exit codes of all three scenarios were not saved to files. I relied on the router transcript, the session snapshot and the plan's milestone note. With no error notices in `s2.err` and `s3.err`, the code returns 0 on `done`.
- Parallel batches have no live run; the REQ's live criterion does not require one.

VR passed: all acceptance criteria complete
VR risk: non-low — live subscription backends (Claude Code 2.1.332 / codex-cli 0.174.0 protocol and missing-session error shapes may drift with CLI upgrades), sessions persist in external CLI stores, and recovery relies on the router's undocumented `state` output; also, in parallel worlds a crash between the router returning a batch and the runner saving it leaves turns only `llm-router --reset` can clear.
VR review round: 1; reviewer: new

## Notes

- Code size went from the AP's "about 600" target to 646 lines (inside the 600–700 band) because of
  recovery, locking and CLI isolation added during AR.
- CLI protocol drift is the main operational risk: session-loss detection matches the exact error
  text of Claude Code 2.1.332 and codex-cli 0.174.0; on drift it fails closed as a backend error
  (memory kept, run stops) rather than silently starting new sessions.
- Recovery depends on the router's undocumented `state` output, pinned to agent-world-skill
  `07a5415`. Re-run `npm test` after updating agent-world-skill.
- Not done (non-goals): streaming, HTTP endpoint, host-action execution, tools, fallback between
  backends. Parallel batches are verified offline only.
- Node does not strip TypeScript under `node_modules`, so the command runs from a clone or `npm link`,
  not a registry install.
