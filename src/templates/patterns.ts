// The ten canonical agent-world-skill workflow patterns as data for `llm-router init`. Agents, context
// scopes and parallelDispatch follow the skill's init-agent-world.md (commit 07a5415); every workflow
// node id equals its agent id. `stops` marks the agents whose prompts end the run with the stop token
// (it is not written to world.json). `cases` are the pattern's deterministic eval routing cases, using
// only steps agent-world-eval.js supports: a user message, then completions of single pending turns.

export type Scope = 'agent' | 'global';
export type AgentSpec = {scope: Scope; role: string; task: string; handoff: string; stops?: boolean; requires?: string[]};
export type Pattern = {
  description: string; turnLimit: number; parallel?: boolean; entry: string;
  agents: Record<string, AgentSpec>; edges: Record<string, string[]>; cases: object[]; note?: string;
};

const user = (content = 'Plan a team offsite for twelve people.') => ({command: 'user', content});
const done = (agent: string) => ({name: `@${agent} ends the run with the stop token`, complete: {agent, content: 'Final answer.\n\n<world>pass</world>'}});
const toCollector = '\n\nWhen your part is done, hand off to @collector on its own line with your result.';

export const patterns: Record<string, Pattern> = {
  'broadcast': {
    description: 'one broadcaster wakes three lanes; a collector merges them',
    turnLimit: 16, parallel: true, entry: 'broadcaster',
    agents: {
      broadcaster: {scope: 'agent', role: 'the broadcaster', task: 'Restate the user request and send it to every lane.',
        handoff: 'Hand off to all three lanes, each mention at the start of its own line:\n\n@researcher what to research\n@critic what to examine\n@planner what to plan'},
      researcher: {scope: 'agent', role: 'the researcher lane', task: 'Collect the facts the request depends on.', handoff: toCollector.trim()},
      critic: {scope: 'agent', role: 'the critic lane', task: 'List the risks, objections and open questions.', handoff: toCollector.trim()},
      planner: {scope: 'agent', role: 'the planner lane', task: 'Propose a concrete plan with steps.', handoff: toCollector.trim()},
      collector: {scope: 'global', role: 'the collector', task: 'Merge the three lanes into one answer for the user.', handoff: 'Do not hand off.', stops: true, requires: ['researcher', 'critic', 'planner']},
    },
    edges: {human: ['broadcaster'], broadcaster: ['researcher', 'critic', 'planner'], researcher: ['collector'], critic: ['collector'], planner: ['collector'], collector: []},
    cases: [
      {name: 'a user message wakes the broadcaster', input: user(), expect: {type: 'agent_instruction', agent: 'broadcaster', workflowNode: 'broadcaster'}},
      {name: 'the broadcaster wakes the three lanes', given: [user()], complete: {agent: 'broadcaster', content: '@researcher\nFacts.\n\n@critic\nRisks.\n\n@planner\nPlan.'}, expect: {type: 'agent_instruction_batch'}},
      {name: 'the collector waits for every lane', given: [user(), {agent: 'broadcaster', content: '@researcher\nFacts only.'}], complete: {agent: 'researcher', content: '@collector\nFacts.'}, expect: {type: 'idle'}},
      {name: 'a lane cannot hand off to another lane', given: [user(), {agent: 'broadcaster', content: '@researcher\nFacts only.'}], complete: {agent: 'researcher', content: '@planner\nPlan this.'}, expect: {type: 'blocked'}},
    ],
    note: 'After a batch the eval harness cannot complete parallel turns, so "the collector runs after all lanes" is covered by llm-router\'s tests.',
  },
  'direct-handoff': {
    description: 'a sender briefs one receiver, who answers',
    turnLimit: 8, entry: 'sender',
    agents: {
      sender: {scope: 'agent', role: 'the sender', task: 'Work out what the user needs and brief the receiver.', handoff: 'Hand off to @receiver at the start of its own line with your brief.'},
      receiver: {scope: 'agent', role: 'the receiver', task: 'Write the final answer for the user from the brief.', handoff: 'Do not hand off.', stops: true},
    },
    edges: {human: ['sender'], sender: ['receiver'], receiver: []},
    cases: [
      {name: 'a user message wakes the sender', input: user(), expect: {type: 'agent_instruction', agent: 'sender'}},
      {name: 'the sender routes only to the receiver', given: [user()], complete: {agent: 'sender', content: '@receiver\nBrief.'}, expect: {type: 'agent_instruction', agent: 'receiver'}},
      {name: 'an off-edge mention blocks', given: [user(), {agent: 'sender', content: '@receiver\nBrief.'}], complete: {agent: 'receiver', content: '@sender\nMore please.'}, expect: {type: 'blocked'}},
      {...done('receiver'), given: [user(), {agent: 'sender', content: '@receiver\nBrief.'}], expect: {type: 'done'}},
    ],
  },
  'multi-agent-fan-out': {
    description: 'a lead fans out to QA and security reviewers; a collector merges',
    turnLimit: 12, parallel: true, entry: 'lead',
    agents: {
      lead: {scope: 'agent', role: 'the lead', task: 'Split the request into a quality review and a security review.',
        handoff: 'Hand off to both reviewers, each mention at the start of its own line:\n\n@qa what to check for quality\n@security what to check for security'},
      qa: {scope: 'agent', role: 'the QA reviewer', task: 'Review for correctness, usability and testing gaps.', handoff: toCollector.trim()},
      security: {scope: 'agent', role: 'the security reviewer', task: 'Review for security and privacy risks.', handoff: toCollector.trim()},
      collector: {scope: 'global', role: 'the collector', task: 'Merge both reviews into one prioritised answer.', handoff: 'Do not hand off.', stops: true, requires: ['qa', 'security']},
    },
    edges: {human: ['lead'], lead: ['qa', 'security'], qa: ['collector'], security: ['collector'], collector: []},
    cases: [
      {name: 'a user message wakes the lead', input: user(), expect: {type: 'agent_instruction', agent: 'lead'}},
      {name: 'one message queues both lanes', given: [user()], complete: {agent: 'lead', content: '@qa\nQuality.\n\n@security\nSecurity.'}, expect: {type: 'agent_instruction_batch'}},
      {name: 'the collector waits for both lanes', given: [user(), {agent: 'lead', content: '@qa\nQuality only.'}], complete: {agent: 'qa', content: '@collector\nQA notes.'}, expect: {type: 'idle'}},
    ],
    note: 'After a batch the eval harness cannot complete parallel turns, so "the collector runs after both lanes" is covered by llm-router\'s tests.',
  },
  'fan-in-collector': {
    description: 'researcher and analyst lanes report to a collector that needs both',
    turnLimit: 12, parallel: true, entry: 'researcher',
    agents: {
      researcher: {scope: 'agent', role: 'the researcher lane', task: 'Gather the facts the request needs.', handoff: 'Hand off to @analyst at the start of its own line with your facts.'},
      analyst: {scope: 'agent', role: 'the analyst lane', task: 'Analyse the facts and draw conclusions.', handoff: 'When your part is done, hand off to @collector on its own line with your conclusions.'},
      collector: {scope: 'global', role: 'the collector', task: 'Combine the research and the analysis into one answer.', handoff: 'Do not hand off.', stops: true, requires: ['researcher', 'analyst']},
    },
    edges: {human: ['researcher', 'analyst'], researcher: ['analyst', 'collector'], analyst: ['collector'], collector: []},
    cases: [
      {name: 'a plain message wakes the researcher', input: user(), expect: {type: 'agent_instruction', agent: 'researcher'}},
      {name: 'mentioning both lanes on separate lines runs them in parallel', input: user('@researcher\nFacts.\n\n@analyst\nAnalysis.'), expect: {type: 'agent_instruction_batch'}},
      {name: 'the researcher hands off to the analyst', given: [user()], complete: {agent: 'researcher', content: '@analyst\nFacts.'}, expect: {type: 'agent_instruction', agent: 'analyst'}},
      {name: 'the collector waits for the analyst', given: [user()], complete: {agent: 'researcher', content: '@collector\nFacts.'}, expect: {type: 'idle'}},
      {name: 'the collector runs after both lanes', given: [user(), {agent: 'researcher', content: '@analyst\nFacts.'}], complete: {agent: 'analyst', content: '@collector\nConclusions.'}, expect: {type: 'agent_instruction', agent: 'collector'}},
    ],
    note: 'A plain message runs the lanes in sequence (researcher, analyst, collector). Mentioning @researcher and @analyst on separate lines runs them in parallel; if the analyst finishes first, it runs once more after the researcher before the collector.',
  },
  'sequential-pipeline': {
    description: 'intake, architect, builder, reviewer and final, in order',
    turnLimit: 12, entry: 'intake',
    agents: {
      intake: {scope: 'agent', role: 'the intake step', task: 'Turn the request into clear requirements.', handoff: 'Hand off to @architect at the start of its own line.'},
      architect: {scope: 'agent', role: 'the architect step', task: 'Design how to meet the requirements.', handoff: 'Hand off to @builder at the start of its own line.'},
      builder: {scope: 'agent', role: 'the builder step', task: 'Produce the deliverable from the design.', handoff: 'Hand off to @reviewer at the start of its own line.'},
      reviewer: {scope: 'agent', role: 'the reviewer step', task: 'Check the deliverable against the requirements and list fixes.', handoff: 'Hand off to @final at the start of its own line.'},
      final: {scope: 'global', role: 'the final step', task: 'Apply the review and give the user the finished result.', handoff: 'Do not hand off.', stops: true},
    },
    edges: {human: ['intake'], intake: ['architect'], architect: ['builder'], builder: ['reviewer'], reviewer: ['final'], final: []},
    cases: [
      {name: 'a user message wakes intake', input: user(), expect: {type: 'agent_instruction', agent: 'intake'}},
      {name: 'intake routes to the architect', given: [user()], complete: {agent: 'intake', content: '@architect\nRequirements.'}, expect: {type: 'agent_instruction', agent: 'architect'}},
      {name: 'the reviewer routes to final', given: [user(), {agent: 'intake', content: '@architect\nR.'}, {agent: 'architect', content: '@builder\nD.'}, {agent: 'builder', content: '@reviewer\nB.'}], complete: {agent: 'reviewer', content: '@final\nFixes.'}, expect: {type: 'agent_instruction', agent: 'final'}},
      {name: 'skipping a step blocks', given: [user()], complete: {agent: 'intake', content: '@builder\nBuild it.'}, expect: {type: 'blocked'}},
    ],
  },
  'intent-router': {
    description: 'a router sends the request to exactly one specialist',
    turnLimit: 8, entry: 'router',
    agents: {
      router: {scope: 'agent', role: 'the intent router', task: 'Decide whether the request is about documentation, code or operations.',
        handoff: 'Hand off to exactly one specialist, at the start of its own line: @docs, @code or @ops. Never mention more than one.'},
      docs: {scope: 'agent', role: 'the documentation specialist', task: 'Answer documentation and writing requests.', handoff: 'Do not hand off.', stops: true},
      code: {scope: 'agent', role: 'the code specialist', task: 'Answer programming and code requests.', handoff: 'Do not hand off.', stops: true},
      ops: {scope: 'agent', role: 'the operations specialist', task: 'Answer deployment, infrastructure and operations requests.', handoff: 'Do not hand off.', stops: true},
    },
    edges: {human: ['router'], router: ['docs', 'code', 'ops'], docs: [], code: [], ops: []},
    cases: [
      {name: 'a user message wakes the router', input: user('How do I roll back a deploy?'), expect: {type: 'agent_instruction', agent: 'router'}},
      {name: 'the router routes to one valid specialist', given: [user('How do I roll back a deploy?')], complete: {agent: 'router', content: '@ops\nRollback question.'}, expect: {type: 'agent_instruction', agent: 'ops'}},
      {name: 'an unknown specialist blocks', given: [user()], complete: {agent: 'router', content: '@billing\nInvoice question.'}, expect: {type: 'blocked', code: 'unknown_mention_target'}},
      {name: 'a specialist cannot route back', given: [user(), {agent: 'router', content: '@docs\nWrite it.'}], complete: {agent: 'docs', content: '@router\nNot mine.'}, expect: {type: 'blocked'}},
    ],
  },
  'fsm-state-token': {
    description: 'a state router moves work through PLAN, EXECUTE and REVIEW states',
    turnLimit: 16, entry: 'state_router',
    agents: {
      state_router: {scope: 'global', role: 'the state router', task: 'Track the workflow state and send the work to the agent for that state.',
        handoff: 'Start every message with the current state token: [STATE=PLAN], [STATE=EXECUTE] or [STATE=REVIEW], and mention the matching agent at the start of its own line (@planner, @executor or @reviewer). When the reviewer approves, write [STATE=DONE], give the user the final answer and end the run.', stops: true},
      planner: {scope: 'agent', role: 'the planner', task: 'Write the plan for the request.', handoff: 'Start your message with [STATE=EXECUTE] and hand back to @state_router at the start of its own line.'},
      executor: {scope: 'agent', role: 'the executor', task: 'Carry out the plan and report the result.', handoff: 'Start your message with [STATE=REVIEW] and hand back to @state_router at the start of its own line.'},
      reviewer: {scope: 'global', role: 'the reviewer', task: 'Review the result; approve it or say what to redo.', handoff: 'Start your message with [STATE=DONE] if you approve, or [STATE=PLAN] to redo, and hand back to @state_router at the start of its own line.'},
    },
    edges: {human: ['state_router'], state_router: ['planner', 'executor', 'reviewer'], planner: ['state_router'], executor: ['state_router'], reviewer: ['state_router']},
    cases: [
      {name: 'a user message wakes the state router', input: user(), expect: {type: 'agent_instruction', agent: 'state_router'}},
      {name: 'the PLAN state routes to the planner', given: [user()], complete: {agent: 'state_router', content: '[STATE=PLAN]\n@planner\nPlan it.'}, expect: {type: 'agent_instruction', agent: 'planner'}},
      {name: 'the planner hands the EXECUTE state back', given: [user(), {agent: 'state_router', content: '[STATE=PLAN]\n@planner\nPlan it.'}], complete: {agent: 'planner', content: '[STATE=EXECUTE]\n@state_router\nPlan.'}, expect: {type: 'agent_instruction', agent: 'state_router'}},
      {...done('state_router'), given: [user()], complete: {agent: 'state_router', content: '[STATE=DONE]\nFinal answer.\n\n<world>pass</world>'}, expect: {type: 'done'}},
    ],
  },
  'debate-ping-pong-loop': {
    description: 'pro and con alternate until a judge decides',
    turnLimit: 8, entry: 'pro',
    agents: {
      pro: {scope: 'agent', role: 'the affirmative debater', task: 'Argue for the proposal in at most 150 words, answering con\'s last point.', handoff: 'Hand off to @con at the start of its own line.'},
      con: {scope: 'agent', role: 'the negative debater', task: 'Argue against the proposal in at most 150 words, answering pro\'s last point.',
        handoff: 'Mention exactly one agent at the start of its own line: @pro for another round, or @judge once pro has spoken twice or the sides agree.'},
      judge: {scope: 'global', role: 'the judge', task: 'Weigh both sides and give a verdict with reasons.', handoff: 'Do not hand off.', stops: true},
    },
    edges: {human: ['pro'], pro: ['con'], con: ['pro', 'judge'], judge: []},
    cases: [
      {name: 'a user message wakes pro', input: user('Should we adopt a four-day week?'), expect: {type: 'agent_instruction', agent: 'pro'}},
      {name: 'con hands another round back to pro', given: [user(), {agent: 'pro', content: '@con\nFor.'}], complete: {agent: 'con', content: '@pro\nAgainst.'}, expect: {type: 'agent_instruction', agent: 'pro'}},
      {name: 'con hands off to the judge', given: [user(), {agent: 'pro', content: '@con\nFor.'}], complete: {agent: 'con', content: '@judge\nAgainst.'}, expect: {type: 'agent_instruction', agent: 'judge'}},
      {...done('judge'), given: [user(), {agent: 'pro', content: '@con\nFor.'}, {agent: 'con', content: '@judge\nAgainst.'}], expect: {type: 'done'}},
      {name: 'the turn limit stops a runaway loop', given: [user(), ...[0, 1, 2, 3, 4, 5, 6].map(i => i % 2 ? {agent: 'con', content: '@pro\nAgainst.'} : {agent: 'pro', content: '@con\nFor.'})],
        complete: {agent: 'con', content: '@pro\nAgain.'}, expect: {type: 'blocked', code: 'turn_limit_reached'}},
    ],
  },
  'orchestrator-worker': {
    description: 'an orchestrator delegates to two workers; a synthesizer merges',
    turnLimit: 12, parallel: true, entry: 'orchestrator',
    agents: {
      orchestrator: {scope: 'global', role: 'the orchestrator', task: 'Split the request into two independent subtasks.',
        handoff: 'Hand off to both workers, each mention at the start of its own line:\n\n@worker_a the first subtask\n@worker_b the second subtask'},
      worker_a: {scope: 'agent', role: 'worker A', task: 'Complete the first subtask.', handoff: 'When done, hand off to @synthesizer on its own line with your result.'},
      worker_b: {scope: 'agent', role: 'worker B', task: 'Complete the second subtask.', handoff: 'When done, hand off to @synthesizer on its own line with your result.'},
      synthesizer: {scope: 'global', role: 'the synthesizer', task: 'Merge both results into one answer for the user.', handoff: 'Do not hand off.', stops: true, requires: ['worker_a', 'worker_b']},
    },
    edges: {human: ['orchestrator'], orchestrator: ['worker_a', 'worker_b'], worker_a: ['synthesizer'], worker_b: ['synthesizer'], synthesizer: []},
    cases: [
      {name: 'a user message wakes the orchestrator', input: user(), expect: {type: 'agent_instruction', agent: 'orchestrator'}},
      {name: 'the orchestrator delegates to both workers', given: [user()], complete: {agent: 'orchestrator', content: '@worker_a\nPart A.\n\n@worker_b\nPart B.'}, expect: {type: 'agent_instruction_batch'}},
      {name: 'the synthesizer waits for both workers', given: [user(), {agent: 'orchestrator', content: '@worker_a\nPart A only.'}], complete: {agent: 'worker_a', content: '@synthesizer\nA.'}, expect: {type: 'idle'}},
    ],
    note: 'After a batch the eval harness cannot complete parallel turns, so "the synthesizer merges after both workers" is covered by llm-router\'s tests.',
  },
  'free-mention': {
    description: 'no graph: coordinator, researcher and critic hand off to any peer',
    turnLimit: 8, entry: 'coordinator',
    agents: {
      coordinator: {scope: 'global', role: 'the coordinator', task: 'Drive the request to an answer, asking peers for help when useful.', handoff: '', stops: true},
      researcher: {scope: 'agent', role: 'the researcher', task: 'Find the facts you are asked for.', handoff: '', stops: true},
      critic: {scope: 'agent', role: 'the critic', task: 'Challenge the current answer and point out gaps.', handoff: '', stops: true},
    },
    edges: {},
    cases: [
      {name: 'a user message wakes the coordinator', input: user(), expect: {type: 'agent_instruction', agent: 'coordinator'}},
      {name: 'any agent hands off to any peer', given: [user(), {agent: 'coordinator', content: '@critic\nChallenge this.'}], complete: {agent: 'critic', content: '@researcher\nCheck the facts.'}, expect: {type: 'agent_instruction', agent: 'researcher'}},
      {name: 'an unresolved mention blocks', given: [user()], complete: {agent: 'coordinator', content: '@nobody\nHelp.'}, expect: {type: 'blocked', code: 'unknown_mention_target'}},
      {...done('coordinator'), given: [user()], expect: {type: 'done'}},
      {name: 'the turn limit bounds an endless exchange', given: [user(), ...[0, 1, 2, 3, 4, 5, 6].map(i => i % 2 ? {agent: 'critic', content: '@coordinator\nAgain.'} : {agent: 'coordinator', content: '@critic\nAgain.'})],
        complete: {agent: 'critic', content: '@coordinator\nAgain.'}, expect: {type: 'blocked', code: 'turn_limit_reached'}},
    ],
  },
};
