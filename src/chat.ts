// agent-world-runner chat: a terminal conversation with one world. Each line typed is one message, run exactly
// as `agent-world-runner "<message>"` runs it. The world's lock is taken only while a message runs, so serve or
// a command-line run can use the world between messages. Ctrl-C stops the running message (its turns
// resume with the next one); at an empty prompt it ends the chat. A second Ctrl-C while a run is still
// stopping exits at once. readline is never paused, because in raw terminal mode Ctrl-C reaches the
// program only through it.
import path from 'node:path';
import readline from 'node:readline';
import {killAll} from './adapters/common.ts';
import {loadConfig} from './config.ts';
import {openWorld, terminalOutput} from './run-world.ts';
import {refuseOldState} from './state.ts';

const help = 'commands: /reset clears the run state and saved turns (keeps agent memory), /help, /exit (or Ctrl-D)';

export async function chat(world: string): Promise<number> {
  try { loadConfig(world); refuseOldState(world); } catch (error) { console.error(`error: ${(error as Error).message}`); return 1; }
  const tty = Boolean(process.stdin.isTTY);
  const rl = readline.createInterface({input: process.stdin, output: process.stdout, terminal: tty, prompt: 'you> '});
  let controller: AbortController | undefined;

  const interrupt = () => {
    if (controller) {
      if (controller.signal.aborted) process.exit(130);
      process.stderr.write('\nnotice: interrupted; unfinished turns resume on the next message\n');
      controller.abort(); killAll();
    } else if (rl.line) {
      // TERM=dumb ignores readline's Ctrl-E/Ctrl-U shortcuts. Clear both fields together.
      Object.assign(rl, {line: '', cursor: 0});
      process.stdout.write('\n'); rl.prompt();
    } else rl.close();
  };
  rl.on('SIGINT', interrupt); process.on('SIGINT', interrupt);

  async function send(message: string) {
    let opened;
    try { opened = openWorld(world); } catch (error) { console.error(`error: ${(error as Error).message}`); return; }
    controller = new AbortController();
    try {
      if (message === '/reset') { await opened.reset(); console.error('notice: router run state and saved turns cleared; agent sessions kept'); }
      else await opened.run(message, terminalOutput(), controller.signal);
    } catch (error) { console.error(`error: ${(error as Error).message}`); }
    finally { opened.release(); controller = undefined; }
  }

  if (tty) { console.error(`chatting with ${path.basename(world)}; ${help}`); rl.prompt(); }
  try {
    for await (const raw of rl) {
      const line = raw.trim();
      if (line === '/exit') break;
      if (line === '/help') console.error(help);
      else if (line === '/reset') await send(line);
      else if (line.startsWith('/')) console.error('unknown command; /help lists commands');
      else if (line) await send(line);
      if (tty) rl.prompt();
    }
  } finally { process.off('SIGINT', interrupt); rl.close(); }
  return 0;
}
