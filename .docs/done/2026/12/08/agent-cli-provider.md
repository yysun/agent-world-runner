# Done: agent-cli provider

## Summary

- `provider: "agent-cli"` runs an agent through the user's own agent-cli, billed to an API key, in a
  chat agent-cli keeps: `--new-chat` on the first turn, `--chat-id` after. The chat id is the stored
  session id.
- `model` is `<llm-provider>/<model>`: `openai` (no model needed), `anthropic`, `google`, `azure`
  (the model is the deployment name; turns run with `--reasoning-effort none`, required by
  gpt-6-luna) or `ollama` (no key; `OLLAMA_BASE_URL`, local by default).
- Each agent gets its own workspace `.llm-router/agent-cli/<id>/`, with the current prompt written
  to `AGENTS.md` before every turn, so prompt edits apply at once. agent-cli receives only its
  provider's variables plus `AGENT_CLI_GLOBAL_SKILLS=false`, runs with read-only tools
  (`web_fetch` stays on, accepted by the user) and `--web-search false`.
- Run ending: models often drop the `<world>pass</world>` stop token when agent-cli returns the
  `final_answer` text. At the user's direction this was fixed in agent-world-skill's router
  (`fa46836`, `eca0139`): in an edge-enforced world, a last step's reply completes the run when
  nothing else is pending or blocked and no other last step replied. A prompt fix tried in
  agent-cli (`08ac9d9`, `c036260`) did not work and was reverted (`8df2147`, `7322f90`).

## Verification

- `npm test`: llm-router 90/90; agent-world-skill 202/202 (guards mutation-checked).
- Live (2026-12-09): probe with azure/gpt-6-luna (reply-only stdout, recall across `--chat-id`,
  `AGENTS.md` edit applies, missing-chat error); E2E `direct-handoff` with the receiver on
  azure/gpt-6-luna and on ollama/gemma4:e4b: both messages exit 0 with `== done ==`, chat resumed
  with both user turns, no world `chats/`. Repeated on Ollama after the agent-cli revert.
- CR passed (two rounds plus re-review); VR passed (below).

## Notes

- Google was not tested live (the key returned 402); Azure replaced it at the user's direction.
- `--reasoning-effort none` is verified only on gpt-6-luna; a non-reasoning Azure deployment may
  refuse it.
- `llama3.2:3b` fails in agent-cli (`max_iterations`); gemma4:e4b works.
- agent-cli saves the reply and the reworded `final_answer` copy as two chat messages, so each later
  turn resends both (extra tokens). Left as an agent-cli issue.
- State-machine and free-mention worlds have no last step and still need the stop token.
- Pre-existing router gap: a stop token from one parallel lane completes the run over another
  lane's pending routing error. (Fixed afterwards in agent-world-skill `0bcbe89`.)
- Commits: llm-router `2148009`..`5a3716c` plus the delivery commit; agent-world-skill `fa46836`,
  `eca0139`; agent-cli `08ac9d9`, `c036260`, reverted by `8df2147`, `7322f90`.

## VR result

## VR re-run: agent-cli-provider (follow-up on my three findings)

All three findings are resolved, and all 14 acceptance criteria stay complete. I changed no files this round: the REQ checkboxes were already all checked, and they are committed in 5a3716c. Nothing paid was run and no key values were printed.

**Finding 1: the agent-cli constraint. Resolved.**
- agent-cli HEAD is 7322f90 (reverts 08ac9d9) on top of 8df2147 (reverts c036260).
- `git diff 130f3b4 HEAD -- core bin tests` is empty. Only the user's own `package.json` and `package-lock.json` changes are uncommitted, and they are outside the story.
- The REQ Constraints section (`.docs/reqs/2026/12/08/req-agent-cli-provider.md`) now:
  - records the user's direction "Fix in ../agent-cli", the attempt, and its revert, so agent-cli ends the story unchanged;
  - records the user-directed router change (fa46836, eca0139) and that it also applies to Claude and Codex worlds. That covers my earlier note on the "Unchanged" criterion.

**Finding 2: the plan's claim about 08ac9d9. Resolved.**
- Plan lines 205-208 now say the revert happened because live-azure still held the reworded duplicate after 08ac9d9, and that the duplicate is left as an agent-cli issue.
- Minor, not blocking: plan line 188 still has the earlier wording "the duplicate message disappeared". The later lines correct it, but a reader could still take it as true.

**Finding 3: the stale "Tested against" line. Resolved.**
- `.docs/llm-router.md:11-13` now names agent-world-skill `eca0139` (needed for runs to end when a model drops the stop token) and agent-cli 0.1.0 tested live with azure/gpt-6-luna and ollama/gemma4:e4b.

**New live evidence (live-ollama3, after the revert)**
- The revert commit is dated 06:41:33 and the run started at 11:42Z (06:42 local), so it ran on the reverted agent-cli, which is linked on PATH to the repo.
- Router state shows `done: true`, two runs, 6 messages and no pending routing errors.
- `sessions.json` has one receiver chat, `20261209T114204Z-5fd305fb`, and its `messages.jsonl` holds both user turns. The world's `.agent-world/` has no `chats/`, and the workspace has `AGENTS.md`.
- The run log `/private/tmp/claude-1227099725/s/792996557660/scratchpad/l3.txt` shows one run ending in `== done ==`. The first run's completion rests on the router state, not on a log line.
- As expected without the prompt line, agent-cli still saves two assistant entries per turn (the reply with `<world>pass</world>`, then the final_answer copy). That is an agent-cli matter outside these criteria.

**Tests:** llm-router `npm test` passes 90/90 at 5a3716c. 5a3716c changes only docs, with no changes under `src/` or `test/` since 56112bc.

**Phased Tasks:** every plan checkbox is still checked.

VR passed: all acceptance criteria complete

(The plan line 188 wording was corrected after this result.)
