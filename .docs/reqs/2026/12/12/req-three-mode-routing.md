# Three-mode routing

People building pipelines rely on each agent to repeat the graph in its answer. In isolated runner trials an omitted handoff ended a pipeline after intake. Reversing two reviews changed whether the collector ran. Reviewers also need to send work back until the latest revision passes. Give fixed steps to the router and leave decisions with agents.

## Acceptance

- [x] An optional workflow.routing in .agent-world/world.json accepts deterministic, guided or free-mention. Reject invalid modes, graph/free pattern mismatches and invalid turn limits before agent execution. Omission preserves existing routing, prompts at runtime, human entry, blocks, recovery and completion.
- [x] Deterministic steps automatically schedule all outgoing branches. Mentions are content. A required join runs once after all its inputs, independent of arrival order. A plain terminal reply finishes the run when no other work remains.
- [x] Guided steps with one successor advance automatically. At a fork exactly one valid agent selection is required. Missing, ambiguous, unknown or disallowed decisions block without defaulting back. Writer → reviewer → writer → reviewer → publisher must deliver feedback and the latest revision, publish only on approval and block endless rejection at the turn limit.
- [x] In graph modes a premature stop halts for clarification without advancing or approving. A new request starts again. Preserve explicit completion for the guided FSM controller. Free discussion allows any peer to ping any other, with a shared conversation in new worlds, explicit finish and bounded turns.
- [x] Init chooses deterministic for direct-handoff, sequential-pipeline, broadcast, multi-agent-fan-out, fan-in-collector and orchestrator-worker, guided for intent-router, debate-ping-pong-loop and fsm-state-token, and free-mention for free-mention. Generated prompts, host instructions and runner prompts agree. All ten run end to end.
- [x] Document configuration, review loop, limits, clarification, compatibility and rollout in README.md and .docs/agent-world-runner.md.

## Boundaries

No migration, new dependency, model calls for routing, node overrides, new loop engine or changes to existing world files. No replacement of prior story records. Earlier init expectations remain relevant to worlds without the field. No outstanding decisions.
