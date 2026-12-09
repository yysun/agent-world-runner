# Probe: stateless turns vs backend sessions (2026-12-08)

Question: can agents run without backend sessions? Each turn would be a fresh call with the
conversation resent from a log llm-router keeps.

Setup:
- Isolated scratch worlds, `init direct-handoff` (sender → receiver), Claude subscription.
- The same 5-message chat in each arm: Kyoto plan, then budget, then Nara on day 2, then
  vegetarian, then a 3-bullet summary.
- Baseline arm: today's `--resume` sessions.
- Stateless arm: `--no-session-persistence`, no session records, and every turn's context prefixed
  with earlier messages' transcript.
- 10 turns per arm. A first stateless attempt was discarded: the probe wrapped the wrong router
  method, so first turns missed the history.

| | Baseline (sessions) | Stateless |
|---|---|---|
| Avg turn time | 4.3 s | 4.7 s (1.1×) |
| Wall time per message | 5.9–12.5 s | 6.8–14.7 s |
| Input tokens processed | 22.7k (14.3k cache reads) | 24.7k (0.9k cache reads) |
| Final answer kept budget, Nara, vegetarian | yes | yes |

Codex: `thread/start` with `ephemeral: true` answered in 4.8 s and wrote no rollout file.

The router's context for a new message holds only that message's run. Without sessions, agents
forget earlier messages unless llm-router keeps a transcript.

Conclusion: stateless works and stays within the stop threshold (≤ 1.5× slower, no lost
constraints). It loses prompt caching, so long chats cost more subscription quota. The user chose
to keep per-agent session ids (Claude, Codex) and to drop Ollama, rather than go stateless.
