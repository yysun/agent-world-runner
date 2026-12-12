# Three-mode routing E2E

Run `node --test test/routing.test.ts test/init.test.ts` from the repository. Use fresh temp worlds and scripted adapters through the real init, runner and router. No provider credentials.

1. Generate each pattern and send a plain request. Check defaults, prompt guidance, expected agents and final reply. With routing omitted, replay historical handoffs and blocks.
2. Run a fixed pipeline without handoffs. Include misleading mentions. Expect each step once. In a parallel review finish A then B and B then A. Both must reach one collector with both results.
3. Run a guided writer and reject the first draft. Confirm the writer receives the critique, the reviewer sees revision two and only approval reaches publisher. Try no choice, mixed targets and repeated rejection. Expect explicit blocks and no publication.
4. Stop early with a clarification. Expect no next step or final approval. Send a fresh request and check restart. Exercise FSM finish and ordinary terminal output.
5. In free discussion ping peers across three roles, check a third peer sees earlier discussion, explicitly finish, then test exhaustion. Invalid modes must fail before a backend call.
