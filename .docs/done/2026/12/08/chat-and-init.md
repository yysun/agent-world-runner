# Done: chat-and-init

## Summary

- **`llm-router chat [--world <dir>]`**: talks to a world one message per line. It uses the same run path as `llm-router "<message>"`, so agents keep their sessions across lines.
  - The world's lock is held only while a message runs, so `serve` or a command-line run can use the world between messages.
  - Ctrl-C stops the running message, and its unfinished turns resume with the next one. Ctrl-C at an empty prompt ends the chat; a second Ctrl-C while a run is still stopping exits 130.
  - `/reset`, `/help` and `/exit` are the commands, and any other `/…` line is refused. Piped input works.
- **`llm-router init <pattern> [--dir <dir>]`**: writes a world for any of the ten canonical agent-world patterns.
  - It writes `world.json`, prompts, `world.eval.md`, and an `llm-router.json` with every agent on Claude.
  - All ten pass the skill's schema and eval script, and each runs a plain message to `done`.
  - It never overwrites an existing world.
- **Command words**: the first argument that is not an option picks the command (`serve`, `chat`, `init` or `help`), so `--world` may come first.
  - A one-word near miss (`server`, `chats`, `int`, `reset`) is refused with a "did you mean" hint and is never sent to the agents.
  - `serve` keeps its name, with no alias. You chose this, and you chose the narrower near-miss distance during VR.
- **Hand-off visibility**: an `… @agent (provider) is working` line is printed per backend turn on the command line and in chat.
  - A run that settles without a final answer prints a `run ended without a final answer …` notice on the command line, in chat and in `serve` replies.
  - Exit codes are unchanged. There is no hand-off timer.
- **Per-turn prompt**: the closing line now asks for each mention at the start of its own line, which parallel handoffs need.

Commits:
- `27c830d`, `311798d`, `54878f0`: REQ, AP and AR.
- `dd2179d`: init templates.
- `a8e367f`: chat, command words, notices and docs.
- `49f1817`: CR fixes.
- `a9dd9d0`: verification record.
- `dc0cb68`: VR fixes.
- The delivery commit.

```mermaid
flowchart LR
  A[argv] --> W{first non-option word}
  W -->|serve / chat / init / help| C[that command]
  W -->|near miss, one word| R[refuse: did you mean]
  W -->|anything else| M[message run]
  C -->|chat| L[read line] --> O[openWorld: lock] --> X[run] --> U[release] --> L
  X -->|no done/blocked/stuck in this message's phase| N[notice: no final answer]
```

## Verification

- `npm test` passed 78/78, on three consecutive runs after the CR fixes and again after the VR fixes.
- `npm run size`: core 1058 lines (budget 1150; chat.ts 57, cli.ts 127, init.ts 100), templates 199 (budget 500).
- Live E2E on the Claude subscription, 8 agent turns:
  - init and refuse-overwrite;
  - a two-message chat in a pseudo-terminal, which kept both sessions;
  - a multi-agent-fan-out run that reached `done`, with the lanes run in parallel.
  - Details are in the plan's "Verification results".
- CR (independent) passed with no major findings. Its fixes, and the rerun that passed, are in `49f1817`.

## Notes

- **Second Ctrl-C (exit 130):** CR verified it by reading the code, and VR confirmed it with a probe. No test covers it.
- **Missing-router notice:** untested. VR probed it in an isolated repo copy.
- **Fan-in-collector:** a plain message runs the lanes one after another. Mentioning both lanes runs them at once, but can cost an extra analyst turn.
- **Pseudo-terminal tests:** they use `test/fixtures/pty.py`, because macOS `script` refuses a pipe as its stdin.
- **Command-line options:** message mode now rejects options it does not know and a repeated `--world`. `<command> --help` prints usage with exit 0.

## VR result

### First pass

> ## VR report: chat-and-init (base `da3b5da`, HEAD `a9dd9d0`)
>
> **Result:** 18 of 19 acceptance criteria are complete and checked in the REQ. The command-word criterion is **blocked** and stays unchecked. Its behaviour matches the REQ as it reads now, but the implementation commit narrowed the criterion's own wording, and no user decision for that change is recorded.
>
> ### What I ran
> - `npm test`: 78/78 pass. `npm run size`: core 1058 (chat.ts 57, init.ts 100, cli.ts 127), templates 199. All are within the plan's budgets.
> - I ran small probes in `/private/tmp/claude-1227099725/s/792996557660/scratchpad/vr/` with fake backends only. Three of them matter for the findings below:
>   - `ten.ts` runs `cli.ts init <id>` and then pipes a plain message into `cli.ts chat` for each of the ten patterns.
>   - `probe2.ts` covers double Ctrl-C, lock sharing, the stall notice, timeout, Ctrl-D, and a missing router.
>   - A set of command-word CLI probes.
>
> ### Chat (all complete)
> 1. **Same run path.** `chat.ts:35-39` uses the same `openWorld().run` and `terminalOutput()` as `cli.ts:89-99`, so the router, sessions, recovery and host-action denial are shared. Messages print as each agent finishes (`run-world.ts:22`).
> 2. **Follow-up messages.** The test "a follow-up continues the sessions with only unseen messages" checks that sessions are kept and the follow-up is resumed with only new input. The live sessions in `et/handoff-demo/.llm-router/sessions.json` show the same ids after both messages, with new seen keys message_0004 and message_0005.
> 3. **Ctrl-C.** The SIGINT test and the pseudo-terminal test cover abort, kill and resume, a partly typed line, and an empty prompt. CR had only read the code for the second Ctrl-C, so I probed it. With a slow router, two SIGINTs exit **130**, and the next run takes over the stale lock and reaches done. Ctrl-D at an empty pseudo-terminal prompt exits 0 with no lock left.
> 4. **Commands.** "/help, unknown commands are not sent, /reset keeps sessions, /exit" passes. `/reset` calls the same `opened.reset()` as `--reset`.
> 5. **Lock.** Tests show the lock is gone between messages and that a locked world is refused while the chat continues. In a probe, a command-line run between two chat messages exited 0 and the chat carried on.
> 6. **Errors and input.** Blocked runs and lock refusals are tested. In a probe, a timeout error kept the chat running. Piped input exits 0. A bad `--world` exits 1. `chat extra words` and `chat --port 1` print usage.
>
> ### Init (all complete)
> - **Patterns.** All ten ids are accepted. With no pattern, `init` lists them with descriptions and exits 1. An unknown pattern does the same, by test and by CLI probe.
> - **Skill conventions.** Every pattern's agents match the skill's pattern-to-sample mapping, and `parallelDispatch` is set only on the four parallel patterns. My script compared `contextScope` with the skill's defaults block in `init-agent-world.md`: 0 mismatches. Prompts:
>   - have no host-action text;
>   - every pattern has a stopping agent;
>   - the free-mention rules are present.
> - **Schema and eval.** All ten pass ajv against the skill schema and `agent-world-eval.js` reports PASS (per-pattern init tests). The eval cases cover the skill's minimum routing table as far as the harness allows. The three batch patterns carry a note saying the join is tested in llm-router instead.
> - **Plain message through chat.** The tests use the runner directly, so I added the real entry point. My probe ran all ten patterns through `cli.ts chat` with scripted replies: all ten exit 0 and reach `== done ==`, with no stall notice and no lock left.
> - **Router path.** The `AGENT_WORLD_ROUTER` test passes, and my probe found the sibling clone. With an isolated repo copy and no router available, `init` omits `router` and prints how to set it.
> - **No overwrite, ids, serve.** Covered by tests, and the live scenario 1 checksums were unchanged on rerun. Kebab-case ids and `serve` listing a generated world under its id are also tested.
>
> ### Command words: BLOCKED (left unchecked)
> - **Behaviour matches the current text.** My probes:
>   - Refused, and never sent to an agent: `server`, `reste`, `Chat`, `rest`, `serverr`, `inut broadcast`.
>   - Sent as messages: `hello`, `test`, `what is a monorepo`.
>   - `help me now` prints usage, and `--world x chat` runs chat.
> - **The criterion was changed during implementation.** Commit `a8e367f` edited the REQ line from "one **or two** letters away" to "one letter away (two for words of five letters or more)". The plan records only "SS: distance 2 everywhere refused `test` and `what`", and no user decision.
> - **What the original wording would require.** `test`, `chatty` and `inti broadcast` would be refused. Today they are sent to the agents; I confirmed this by probe.
> - **Ambiguous reading.** Even under the new wording, "words of five letters or more" can be read as applying to the typed word alone. Under that reading `chatty` (distance 2 from `chat`) should be refused. The code also requires the command itself to have five or more letters (`cli.ts:52`).
> - **Needed:** the user confirms the narrowed rule and how it is read, or the original rule is restored.
>
> ### Hand-off visibility (complete)
> - **Stall notice.** It appears on the command line and in chat (probes B and C) and in serve replies (handoff test), always with exit 0. Negative cases are tested: done, blocked, error, interrupted, stuck, an early lane dropping its handoff, and a recovered run.
>   - **Wording mismatch:** the code (`runner.ts:149`) appends "(or a join is waiting for a lane that never ran)" to the REQ's exact text. That suffix came from AR round 3 in the plan (`dd2179d`), but the REQ was never updated. Nothing the REQ asks for is missing, so I counted it complete; the REQ wording should be reconciled.
> - **"Is working" lines.** Each turn prints `… @<agent> (<provider>[/<model>]) is working` (handoff tests; chat test counts it). Serve leaves it out (test).
> - **Timeout.** It is unchanged (no diff in the adapters). In a probe with `LLM_ROUTER_TURN_TIMEOUT_MS=700`, the run ended with `TIMEOUT`, the turn was saved, and the next run printed "finishing 1 saved turn". No hand-off timer was added.
>
> ### Live acceptance (complete; existing evidence reused)
> - **Two-message chat.** `et/handoff-demo`:
>   - The router state shows both messages and both answers, and the second answer reworks the Kyoto plan as a budget trip.
>   - Session ids are the same in `s1.json` and in `sessions.json`.
>   - The eval reports PASS and no lock is left.
> - **Fan-out run.** `et/s3.out` and `s3.err` show lead, then security and qa, then collector, then `== done ==`. The router state shows `done: true` with nothing pending.
> - **Gap:** the scenario 2 terminal transcript and the scenario 3 exit code were not saved to files. Those two rest on the plan's record, backed by the state files above.
>
> ### Plan tasks, superseded notes, constraints
> - Every Phased Task in the plan is checked, and each one has matching tests or docs.
> - Both notes the REQ asks for are present: the runner REQ has its "Editing worlds" note, and the openai-endpoint REQ (and its done note) mark the old `serve` rule as superseded.
> - The living doc has its "Chat" and "Creating a world" sections, and the README has the `init`/`chat` quick start.
> - There are no new dependencies.
>
> ### Minor, not blocking
> - Generated prompts read "in a intent-router workflow", which is a grammar slip.
> - `chats --reset` runs the reset rather than refusing `chats`. Nothing is sent to an agent.
>
> ### REQ edits
> In `/Users/esun/Documents/Projects/llm-router/.docs/reqs/2026/12/08/req-chat-and-init.md` I checked 18 criteria and left the Command words criterion (line 76) unchecked. I made no other edits and no commits.
>
> VR incomplete: the user must confirm the near-miss rule that commit a8e367f narrowed in the REQ ("one or two letters away" became "one letter, two for words of five letters or more"; `test`, `chatty` and `inti broadcast` are now sent as messages), or the original rule must be restored. The REQ's hand-off notice text should also be updated to match the implemented suffix.

### Final pass, after the user's decision

> ## VR rerun: chat-and-init, Command words criterion
>
> The Command words criterion now passes. The REQ was edited to the narrower rule the user approved, and the code behaves exactly as that text says. All 19 criteria are now checked; the coordinator had already checked this one, so I left the REQ as it was. I made no edits of my own and no commits.
>
> ### Command words (complete)
> - **REQ text** (uncommitted, line 76 onwards): it now says "two when both the word and the command have five letters or more; user decision 2026-12-08, replacing 'one or two letters'". That matches the "Keep narrowed rule" option the user chose.
> - **Code** (`src/cli.ts:48-53`): it allows distance 2 only when `word.length >= 5 && command.length >= 5`, which is the same rule.
> - **Refused**, exit 1 with a "did you mean" hint and no backend call:
>   - this rerun: `what` → "chat";
>   - earlier probes: `server`, `chats`, `int` (test), `reste`, `rest`, `serverr`, `inut broadcast` and `Chat`.
> - **Sent as messages:** `test`, `chatty`, `inti broadcast`, `hello`, `servers please now` and `what is a monorepo`.
> - **Still holds:**
>   - `--world x chat` runs chat.
>   - A quoted `"serve me a plan"` runs as a message.
>   - `help` and `--help` list every command.
>   - `help me now` prints usage.
> - **Docs match:** `.docs/llm-router.md:35-36` (uncommitted) and the plan's decisions note now use the same "both the word and the command" wording.
>
> ### Other edits in `dc0cb68` (verified)
> - **Article fix** (`src/init.ts:33`): prompts now read "in an intent-router workflow", "in an orchestrator-worker workflow" and "in a broadcast workflow". A regenerated intent-router world still passes `agent-world-eval.js`.
> - **Notice wording:** REQ line 91 now quotes the full notice with the "(or a join is waiting for a lane that never ran)" suffix. That matches `src/runner.ts:149`, which settles the wording mismatch from my first report.
> - **Tests:** `npm test` passes 78/78 on the current tree.
>
> ### Minor, not blocking
> - **Plan note example:** the SS note in the plan says the old rule (distance 2 everywhere) refused `test` and `cat`. `cat` is only one letter from `chat`, so the narrowed rule still refuses it and it does not show why the rule was narrowed. `test` is the real example.
> - **Code comment:** `src/cli.ts:47` still says "two for words of five letters or more" without "and the command". The code itself is correct.
>
> The REQ, plan and living-doc edits are still uncommitted; the coordinator should commit them.
>
> VR passed: all acceptance criteria complete

(After VR: the plan note example became `test`/`chatty`, and the `cli.ts` comment now says "both the word and the command". Both were comment-only changes.)
