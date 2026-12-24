// A stand-in for Ollama behind the gateway in the confinement check (see
// docs/development.md#confinement-check). It answers the Ollama API the gateway's
// provider test reads, and the OpenAI API the gateway's nodes use for chat, always with
// "ok". It listens on 127.0.0.1 only; the port is the first argument (default 11500).
import http from 'node:http';

const MODEL = 'ci-model';
const port = Number(process.argv[2] ?? 11500);

const show = {
  capabilities: ['completion', 'tools'],
  parameters: 'num_ctx 8192',
  model_info: { 'llama.context_length': 32768 },
};

function json(res, body, status = 200) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

function chat(res, request) {
  const usage = { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 };
  const base = { id: 'chatcmpl-ci', created: 0, model: request.model ?? MODEL };
  if (!request.stream) {
    json(res, { ...base, object: 'chat.completion', usage,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (chunk) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', ...chunk })}\n\n`);
  send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] });
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  if (request.stream_options?.include_usage) send({ choices: [], usage });
  res.end('data: [DONE]\n\n');
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/api/version') return json(res, { version: '0.40.22' });
    if (req.method === 'GET' && url === '/api/tags') {
      return json(res, { models: [{ name: MODEL, model: MODEL,
        details: { parameter_size: '1B', quantization_level: 'Q4_K_M' } }] });
    }
    if (req.method === 'GET' && url === '/api/ps') return json(res, { models: [] });
    if (req.method === 'GET' && url === '/v1/models') {
      return json(res, { object: 'list', data: [{ id: MODEL, object: 'model' }] });
    }
    let request = {};
    try {
      request = body ? JSON.parse(body) : {};
    } catch {
      return json(res, { error: 'invalid json' }, 400);
    }
    if (req.method === 'POST' && url === '/api/show') {
      return request.model === MODEL ? json(res, show) : json(res, { error: 'not found' }, 404);
    }
    if (req.method === 'POST' && url.endsWith('/chat/completions')) return chat(res, request);
    json(res, { error: 'not found' }, 404);
  });
});

server.listen(port, '127.0.0.1', () => console.log(`fake ollama on 127.0.0.1:${port}`));
