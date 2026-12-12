# Separate runner profiles

Base `fddd379b893f24443e1c001ab68fd5ca5a3d77c4` on main, clean at entry.

Use one fixed profile per subscription backend under the operating user's home. Keep credentials outside worlds and avoid a login for every agent. The process environment is the boundary. No change to global settings, prompt assembly or workflow configuration. Never share or duplicate authentication files. An isolated profile can require a one-time interactive login and its own model defaults.

[Codex storage](https://learn.chatgpt.com/docs/environments/network-file-systems) covers private job homes and separate indexes. [Claude Code profiles](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts) cover session history and subscription login. Managed policy redirecting storage and nonstandard CLI wrappers are outside the local default profile guarantee.

## Phased Tasks

### 1. Verify the local storage boundary

- [x] Probe installed Codex with two scratch homes, a two-minute limit and zero model turns. Verify separate local database paths and unauthenticated account behavior. Stop if the homes share state or the protocol cannot identify a missing login. Use vendor documentation and executable doubles for Claude.

Codex CLI 0.174.0, macOS, two temporary homes with matching private SQLite roots. Each app-server returned null from account/read and an empty thread/list. Each created its own state_5.sqlite (distinct files). No turns, 0.4 s. Repeated with only CODEX_HOME and no inherited CODEX_SQLITE_HOME, matching the existing child allowlist. Same distinct databases (0.3 s). Keep the allowlist unchanged. Scratch data removed.

- [x] Implement the private directory helper and test safe creation, reuse and invalid paths in isolation.

Milestone `239b7e9`, focused profile tests 2/2 passed.

- [x] Prepare offline process fixtures for isolated login, creation and resume, independently of legacy routing. Exercise the subscription adapters against these fixtures before connecting them to real worlds. Keep test homes disposable.

### 2. Preserve existing IDs and route new sessions

The pending migration preference only applies to changing existing IDs. Keep their existing handling, with no automatic migration or reset. The disposable adapter probe showed that creation and resume need the same profile. Record the owning profile as an optional fact only for newly isolated sessions, `profile: "runner"` next to the existing session ID. Existing records retain their original shape and meaning. No migration. Older binaries ignore extra fields and cannot select the new directory automatically, so document how to preserve an isolated conversation across rollback. Never point a mixed-profile conversation at an old binary.

- [x] In state, runner and the real adapter factory route new sessions and IDs marked runner to dedicated profiles. Legacy IDs use their original adapter with no lookup across profiles. Keep Claude auth cached separately. Have real isolated sends return the profile alongside the ID, leave injected backends and agent-cli unchanged. Verify mixed old/new records, loss and retry.

- [x] In the subscription adapters, select absolute private homes on demand under `~/.agent-world-profiles/{codex,claude}`. Avoid collisions with disposable state even in a home-directory world. Create profiles only on send, reject symlinks at the root or provider directory, restrict new directory access, keep interactive variables out of child processes, and make setup errors actionable. Keep ChatGPT/subscription checks and Codex persistence.
- [x] Cover lifecycle, profile selection and error paths through executable doubles. Update init instructions, README and the runner guide.
- [x] Run `npm test`, `npm run test:package` (including build) and the story E2E spec. Use temporary data. Report the external UI and authenticated service limits separately.

Milestone `1203cd4`. Build passed, 7 focused tests passed. The compiled CLI with a real Codex 0.174.0 in a disposable HOME created state_5.sqlite under the private profile and stopped at CHATGPT_LOGIN_REQUIRED with the expected command. No generation. Core size went from 1200 to 1268 lines. No extra backend calls on the ordinary path.

Node 22.23.4, macOS. CR round 1 passed. TT passed 208/208 with TERM=xterm-256color and 1/1 for npm run test:package. ET passed 5/5 with node --test test/isolation.test.ts. Executable doubles exercised both providers. Live account generation, desktop sidebar and real Claude were outside these checks.
