// Ollama backend: its OpenAI-compatible chat endpoint is stateless, so this adapter owns each
// session's history file. Ollama truncates long histories at the model's context size.
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {writeJsonAtomic} from '../state.ts';
import {BackendError, SessionLost, type Adapter} from './common.ts';

export function createOllamaAdapter(options: {historyDir: string; fetch?: typeof fetch}): Adapter {
  const request = options.fetch || fetch;
  return {
    async send(input) {
      const sessionId = input.sessionId || randomUUID();
      const file = path.join(options.historyDir, `${sessionId.replace(/[^\w-]/g, '_')}.json`);
      let history: {role: string; content: string}[];
      if (input.sessionId) {
        if (!existsSync(file)) throw new SessionLost();
        history = JSON.parse(readFileSync(file, 'utf8'));
      } else history = [{role: 'system', content: input.systemPrompt}];
      history.push({role: 'user', content: input.text});
      const base = (input.agent.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');
      const signals = [AbortSignal.timeout(input.timeoutMs), ...(input.signal ? [input.signal] : [])];
      let response: Response;
      try {
        response = await request(`${base}/chat/completions`, {method: 'POST', headers: {'content-type': 'application/json'},
          body: JSON.stringify({model: input.agent.model, messages: history, stream: false}), signal: AbortSignal.any(signals)});
      } catch { throw new BackendError(input.signal?.aborted ? 'CANCELLED' : 'OLLAMA_UNAVAILABLE'); }
      if (!response.ok) { await response.body?.cancel(); throw new BackendError(`OLLAMA_HTTP_${response.status}`); }
      let data: any;
      try { data = await response.json(); } catch { throw new BackendError('INVALID_PROTOCOL'); }
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text) throw new BackendError('EMPTY_OUTPUT');
      history.push({role: 'assistant', content: text});
      writeJsonAtomic(file, history);
      return {sessionId, text, model: data.model || input.agent.model || 'ollama'};
    },
  };
}
