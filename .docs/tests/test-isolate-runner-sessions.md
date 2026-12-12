# Isolated runner profiles

Run `node --test test/isolation.test.ts` in the checkout with disposable homes, worlds and executable doubles. Exercise the public interface and actual adapter subprocesses. Do not use a live model.

1. Use a disposable home as a world and check profiles are separate from its deletable state. Plant interactive profile variables and key canaries. Run a mixed workflow and a follow-up through separate processes. Check Codex start and resume, Claude auth, creation and resume, distinct persistent profile directories and unchanged personal stores. Confirm no interactive override, cross-provider home or API key reaches either child.
2. Run chat and HTTP using the same adapters. Observe reuse within a chat, different session IDs for independent chats and the same profile per provider.
3. Simulate missing isolated logins for both providers while personal login is available. Check login instructions, no generation and no fallback. Restore the isolated login and retry. Check that an unusable directory fails closed.
4. Seed a pre-upgrade record with a matching personal session. Mix it with a fresh agent. Run twice and verify the original ID stays in its own home while the new one stays isolated. Lose an isolated session, plant a matching personal ID, and verify recovery creates only a fresh isolated ID.
