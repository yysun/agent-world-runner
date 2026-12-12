# Separate runner history from personal chats

## Summary

New subscription sessions use dedicated Codex and Claude Code profiles. The runner records which profile owns each new session. Previously saved IDs continue where they started.

## Verification

AR risk: non-low — profile selection affects authentication and session storage.
AR review round: 1; reviewer: new

AR blocked: the proposed profile root collides with disposable world state when the world is `$HOME`. Existing session handling also remained unresolved.

AR risk: non-low — profile selection affects authentication and session storage.
AR review round: 2; reviewer: reused

AR fixed: the independent helper and probe use a separate profile root. Rerun result passed for that scope.

AR risk: non-low — profiles determine access to persistent session history and credentials.
AR review round: 3; reviewer: reused

AR passed: no blocking architecture flaws

Round 3 covered isolated adapter tests. Round 4 reviewed the full change with existing session handling.

AR risk: non-low — new subscription records affect authentication, persistent storage and rollback.
AR review round: 4; reviewer: reused

AR passed: no blocking architecture flaws

CR risk: non-low — authentication, session persistence and downgrade behavior changed.
CR review round: 1; reviewer: reused

CR passed: no major findings

## Notes

Sign in once per backend following the [runner guide](../../../../agent-world-runner.md#runner-profiles). Existing conversations can still update in personal history. Back up state before changing versions. Earlier releases discard profile information on save.

## Final verification review

VR risk: non-low — authentication, session persistence and downgrade behavior changed.
VR review round: 1; reviewer: reused

1. Complete. The real adapter factory isolates profile selection for both providers. Executable doubles verified authentication, creation and resume under the same private paths. Codex CLI 0.174.0 created distinct local databases in disposable homes.
2. Complete. CLI, chat, reset and HTTP tests verified session continuity and distinct IDs. The regression suite covered recovery, agent-cli and tool restrictions.
3. Complete. Missing logins stopped before generation and returned setup commands. Tests verified retry, key filtering and no personal fallback. The compiled CLI reproduced the missing-login path with real Codex.
4. Complete. Legacy IDs retained their original profiles. Lost isolated IDs restarted in isolation even with matching personal IDs. Independent compiled CLI checks confirmed separate authentication for mixed legacy and isolated agents on each backend.
5. Complete. Init, README and the runner guide cover setup, existing history, profile ownership and rollback.

All plan tasks complete. CR passed. On macOS with Node 22.23.4, TT passed 208/208 and package testing passed 1/1. ET passed 5/5. Verification covers local storage and subprocess behavior. Live generation, desktop sidebar visibility and real Claude Code were not tested.

VR passed: all acceptance criteria complete
