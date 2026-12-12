# agent-world

Create a team of agents, send it a task, and follow the handoffs in your terminal.
Choose from ten workflow patterns, including a fixed pipeline, a debate with a judge,
and parallel reviews. Each agent keeps its own session between messages.

**Upgrading from 0.x?** Version 1 replaces the web server and JavaScript library with
the workflow CLI. Running `agent-world` now prints help. The library exports,
`agent-world-cli` and `agent-world-server` are no longer included. Pin
`agent-world@0.15.0` for those features or run `npx agent-world@0.15.0` for the old web UI.

## Start a debate

Use Node.js 22.18 or newer and the Codex CLI signed in with ChatGPT.
Creating a world writes local files. Sending the first message uses your subscription.

```bash
npm install -g agent-world
agent-world init debate-ping-pong-loop --dir my-debate
cd my-debate
agent-world "Should a team of five adopt a monorepo?"
agent-world chat
```

In chat, enter one message per line. Use `/help` for commands and `/exit` to quit.
For a one-off invocation without a global install, try `npx agent-world@1 --help`.

## Customize a world

Run `agent-world init` to list patterns. Edit the workflow in `.agent-world/world.json`,
roles in `.agent-world/prompts/`, and providers or models in `agent-world-runner.json`.
New worlds use Codex. Existing worlds keep their settings and sessions.
The runner also supports Claude Code and agent-cli if configured.

## Connect a chat UI

From the world folder, run `agent-world serve --world .` and point the UI at
`http://127.0.0.1:8787/v1`. The endpoint has no API key. Any local process or Docker
container that can reach it can use the configured subscriptions or API keys.

See the [runner guide](.docs/agent-world-runner.md) for routing, configuration, recovery,
and migration from llm-router. The `agent-world-runner` command remains an alias.

## Development

Run `npm ci`, then `npm test` for the offline suite and `npm run test:package` to
build, pack and install the CLI in a temporary directory. Run `npm run dev` to serve
`examples/debate` with automatic restarts. Use `npm run dev -- --port 8788` to change the port.

## Publishing

Push a stable version tag such as `v1.0.1` matching the version in `package.json`.
[GitHub Actions](.github/workflows/publish.yml) runs the tests, installs the packed
CLI in a clean directory, then publishes that same archive to npm as `latest` with
provenance. npm trusts `yysun/agent-world-runner` and `publish.yml` through OIDC.
No npm token is needed in GitHub. Branch pushes and prerelease tags do not publish.
