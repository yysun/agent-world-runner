# Three-mode routing

## Summary

New worlds choose deterministic, guided or free-mention routing at initialization. Fixed steps advance on plain replies, reviewers can request another revision and newly created discussion peers share the conversation. Omit workflow.routing to preserve existing worlds.

## Verification

The independent reviewer checked the public configuration and parallel scheduling design, then reproduced the four regressions in the plan and verified the fixes. The full test run needed an interactive terminal type for the existing chat Ctrl-C check. The first run stalled there under TERM=dumb.

AR risk: non-low — Public routing configuration, parallel scheduling and completion semantics change.
AR review round: 1; reviewer: new

AR passed: no blocking architecture flaws

CR risk: non-low — Public routing, run completion and concurrent dispatch.
CR review round: 2; reviewer: reused

CR fixed: premature collection, duplicate host denials, false reset advice and email parsing were corrected; rerun result passed

## Notes

The router adds no model calls for decisions. A premature graph stop requests clarification and blocks the run. The next request starts again. Older runners ignore the new field, so restore matching prompts and configuration together. Provider behavior with live models was outside this offline verification.

## Final verification review

VR risk: non-low — Public routing, completion and parallel scheduling changed.
VR review round: 1; reviewer: reused

1. Complete — Invalid configurations failed before backend calls. Legacy pattern cases and recovery tests passed.
2. Complete — Both lane orders produced one collector with both results. Early human entry and host requests could not bypass prerequisites.
3. Complete — Guided forks blocked invalid decisions and exhausted retries. The documented loop published revision three after two rejections.
4. Complete — Clarification blocked and restarted. FSM completion, shared free discussion and turn limits passed.
5. Complete — All ten generated patterns ran to completion with matching routing defaults and prompt guidance.
6. Complete — README links to the guide covering configuration, review loops, limits, clarification and rollback.

All plan tasks complete. CR passed round 2. Recorded verification on Node 22.23.4 passed 201/201 tests with `TERM=xterm-256color` and 41/41 targeted E2E tests using scripted responses.

VR passed: all acceptance criteria complete
