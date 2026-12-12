# agent-world

Run multi-agent workflows from your terminal. Give two agents a proposal to debate,
watch them challenge each other, and get a verdict from a third agent. Each agent
keeps its own session, so you can follow up without repeating the brief.

[Install from npm](https://www.npmjs.com/package/agent-world) · [Workflow patterns](#choose-a-workflow) · [Runner guide](.docs/agent-world-runner.md) · [Upgrading from 0.x](#upgrading-from-0x)

## Run your first debate

You need **Node.js 22.18 or newer** and the **Codex CLI**. Sign in with ChatGPT
once for the runner. Its new conversations use a separate local history, even
when you already use Codex in the desktop app. [Existing agents keep their original sessions](.docs/agent-world-runner.md#runner-profiles).

Creating a world only writes local files. Sending a message uses your subscription
for each agent turn.

```bash
npm install -g agent-world
(umask 077 && mkdir -p "$HOME/.agent-world-profiles/codex")
CODEX_HOME="$HOME/.agent-world-profiles/codex" codex login

agent-world init debate-ping-pong-loop --dir my-debate
cd my-debate
agent-world "Should our team of five move three services into one monorepo?"
```

`@pro` makes the case for the move. `@con` challenges it and chooses whether to
start another round or call `@judge`. Look for the verdict under `== done ==`.

Run `agent-world chat` in the same folder and ask *What if each service has a
different release schedule?* Enter one message per line. Type `/exit` to quit.

To skip the global install, replace `agent-world` with `npx agent-world@1` in
any command. Try `npx agent-world@1 --help` to see the commands.

## Choose a workflow

A **world** is a folder containing the agents, their instructions, and the rules
for who speaks next. Run `agent-world init` to list all ten patterns. To create
another world, use `agent-world init <pattern> --dir <folder>`.

| If you want to… | Use this pattern |
| --- | --- |
| Have one agent brief another who writes the answer | `direct-handoff` |
| Move a task through planning, implementation, and review in order | `sequential-pipeline` |
| Send a request to exactly one specialist | `intent-router` |
| Get a verdict after hearing both sides | `debate-ping-pong-loop` |
| Run QA and security reviews in parallel, then combine findings | `multi-agent-fan-out` |
| Send the same brief to three agents and combine their replies | `broadcast` |
| Require both research and analysis before the final answer | `fan-in-collector` |
| Let a lead split the work between two agents | `orchestrator-worker` |
| Move between explicit plan, execute, and review states | `fsm-state-token` |
| Let agents choose who speaks next without a fixed sequence | `free-mention` |

## Work with an existing world

These commands assume you are in the world folder. From elsewhere, pass
`--world <folder>` instead of using the current directory.

| Command | What it does |
| --- | --- |
| `agent-world "Your question"` | Run one request and print each turn. |
| `agent-world chat` | Continue the conversation. Use `/help`, `/reset`, or `/exit` inside chat. |
| `agent-world --reset` | Clear workflow state and saved turns. **Agent memory is preserved.** |
| `agent-world serve --world .` | Expose the world to a local chat UI. |

If a run is interrupted, the next message resumes unfinished turns. Use
`--reset` if you want to discard that work. See [recovery and state](.docs/agent-world-runner.md#recovery-and-state).

### Customize the agents

- Edit `.agent-world/prompts/judge.md` to change how the debate is decided.
- Edit `.agent-world/world.json` to change the [routing rules](.docs/agent-world-runner.md#routing) or turn limit.
- Edit `agent-world-runner.json` to set a provider or model for each agent.
  New worlds use Codex. [Backend options](.docs/agent-world-runner.md#backends) also include Claude Code and agent-cli.

### Connect a chat UI

From `my-debate`, run `agent-world serve --world .`. Set the OpenAI-compatible
base URL to `http://127.0.0.1:8787/v1` and select `my-debate` as the model.
To check which worlds are available, run `curl http://127.0.0.1:8787/v1/models`
in another terminal.

**The endpoint has no authentication.** Any local process or Docker container
that can reach it can use your configured subscriptions or API keys. Stop the
server with Ctrl-C when you finish. See the [endpoint guide](.docs/agent-world-runner.md#serving-an-openai-compatible-endpoint).

## Upgrading from 0.x

**Version 1 replaces the web UI and JavaScript library with the workflow CLI.**
Running `agent-world` now prints help. Pin `agent-world@0.15.0` if you need
the library exports, `agent-world-cli`, or `agent-world-server`. To launch the
old web UI, run `npx agent-world@0.15.0`.

Already using `agent-world-runner`? That command remains an alias. Your world
files, settings, and sessions stay in place. For older `llm-router` worlds,
follow the [migration guide](.docs/agent-world-runner.md#moving-a-world-from-llm-router).

## Development and releases

From a checkout, run `npm ci` followed by `npm test` for the offline suite.
`npm run test:package` builds the CLI and tests a clean install of the npm archive.
`npm run dev` serves `examples/debate` and restarts on code changes. Use
`npm run dev -- --port 8788` to change the port.

To publish a stable patch from a clean, up-to-date `main` branch, run

```bash
tag=$(npm version patch) && git push origin main "refs/tags/$tag"
```

The [publish workflow](https://github.com/yysun/agent-world-runner/actions/workflows/publish.yml)
checks that the stable tag matches `package.json`, runs the tests, and publishes
the tested archive to npm as `latest` with signed provenance. It uses npm trusted
publishing through GitHub OIDC. Branch pushes alone and prerelease tags do not publish.
