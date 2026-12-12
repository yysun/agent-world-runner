# Keep workflow sessions out of personal history

Each workflow can add several backend chats to a user's interactive history. The runner needs those sessions to remember earlier messages. The router alone cannot restore them, as the [stateless probe](../../../../probes/stateless-turns-2026-12-08.md) showed.

## Acceptance

- [x] New Codex and Claude Code sessions use separate, persistent runner profiles outside worlds and personal CLI histories. Inherited interactive profile settings cannot redirect these calls. The same profile handles authentication, creation and resume.
- [x] CLI, chat and HTTP keep agent memory across calls and restarts. Different agents and HTTP chats keep distinct session IDs. Reset, lost-session recovery, agent-cli and tool restrictions retain their behavior.
- [x] Missing isolated login fails before generation with actionable guidance. Never copy credentials or use a personal login or an API key as a fallback. A user can retry after signing in.
- [x] Legacy IDs continue in their original profiles. An isolated ID never falls back to a personal profile, even when the session disappears.
- [x] First-run and upgrade guidance explain profile scope, login, existing history and rollback.

## Boundaries

Local session discovery under the standard CLI storage contracts. Preserve provider-owned history. No deletion, automatic archive, credential migration, global shell changes, server-side retention claims or new dependencies. Use disposable data and executable doubles for both backends, plus local Codex storage checks. No Claude execution or paid API calls.

Changes the backend and memory rules in `.docs/agent-world-runner.md` and onboarding in `README.md`. Historical records remain evidence of previous behavior.

## Existing data

Preserve the current resume path for pre-existing IDs. No migration or fresh start for old agents. Their follow-ups can still appear in interactive history. This leaves any future decision on moving or abandoning their memory to the owner. New sessions after a provider change or confirmed loss are isolated. Only new isolated IDs need a record of which profile owns them.

Partially supersedes the two-field restriction for new subscription records in [lighter sessions](../08/req-lighter-sessions.md) and the shared-history behavior in [the original plan](../../../../plans/2026/12/08/plan-llm-router-runner.md). Existing record and agent-cli shapes remain unchanged.
