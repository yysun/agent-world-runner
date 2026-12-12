# Three-mode routing

Git base ea52457be0f025e516eac3697e75fff89393088f. No initial edits.

Opt in through workflow.routing. Keep world.mode, human entry and legacy execution. Free-mention stays graphless. Decisions use existing line-start mentions or world TO. Free discussions select a peer or finish. Explicit graph stops before the last step use the existing blocked outcome for clarification, except the guided FSM entry can finish. A new top-level request restarts after a block. No persisted wait state or schema migration. Roll back between runs with matching prompts and config. Older runners ignore the field.

## Phased Tasks

### 1. Route a completed turn safely
- [x] In src/router/agent-world-router.cjs validate modes against graph shape, enforce positive integer limits and expose per-turn routing instructions. Reuse queue, completion and error mechanisms. For deterministic DAGs derive ready joins from completed nodes and incoming work, skip nodes already scheduled or completed. Preserve serial and parallel execution. Guided revisits must remain possible. Keep host action handling. Avoid accidental terminal completion from nonterminal or human stop text.
- [x] Exercise opt-in and legacy behavior on isolated worlds, including strict fork selection, blocked recovery, turn limits, terminal output, join ordering and review freshness. No live providers. Use existing test helpers. Limit initial routing trial to two fixture worlds and both completion orders before extending init. Stop and revisit design if scheduling depends on reply order.

### 2. Generate usable worlds
- [x] Set defaults in src/templates/patterns.ts, generate matching system prompts and config in src/init.ts and use router guidance in src/prompt.ts. Preserve the fan-in sequential default and explicitly requested parallel pair, avoiding an extra analyst run. Give all newly generated free peers global context.
- [x] Update test/init.test.ts and pattern cases for new defaults. Replay prior routing cases with routing omitted. Verify plain replies, generated instructions and all ten patterns. Run npm test and the focused E2E file per story spec.
- [x] Update README.md and .docs/agent-world-runner.md with the public field, review example, fan-in semantics, safety limits and rollback.

Milestone 84c4347 passed the two-world trial (both join orders and guided revision), opt-in routing, legacy router and handoff checks. The handoff HTTP test required localhost outside the sandbox.

Milestone cae8daa passed the 41 focused init, routing and prompt checks. Full suites and E2E follow review.

### 3. Close routing failures found during review
- [x] Protect joins against early human entry and host requests. In the parallel fixture a host request counted as a finished lane and two concurrent completions returned the same pending action. Derive readiness from outstanding work and handle each denial once per run in src/runner.ts.
- [x] Exclude budget-deferred turns from awaitingTurns to avoid a false reset warning. Distinguish email text from two handoffs on the decision line. Reproduce each through isolated runner checks before re-review.

Milestone 27ec3b4 reproduced four failures before the fixes. All 21 runner routing checks passed afterward.

## Review and verification evidence

AR passed on the initial plan. CR round 1 identified four failures covered by phase 3. The independent reviewer retested them on 27ec3b4 and passed round 2.

On Node 22.23.4 the first npm test run passed 200 tests and stalled on the chat Ctrl-C case under TERM=dumb. The isolated case passed with normal terminal editing. TERM=xterm-256color npm test then passed all 201 tests. The dedicated node --test test/routing.test.ts test/init.test.ts run passed 41/41 including the ten generated workflows. HTTP tests used temporary localhost listeners. All agent responses were scripted. A separate runner check loaded the documented guided graph, rejected v1 and v2, then delivered v3 and its approval to publisher.
