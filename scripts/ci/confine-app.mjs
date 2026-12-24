// The Aether side of the confinement check (see docs/development.md#confinement-check).
// It runs inside `lgw confine`, in a container whose only way out is the gateway, from the
// built bundle (`npm run build`): it starts the server, registers an OpenAI-compatible
// endpoint through the REST API, sends one prompt with the CLI and expects an answer.
//
//   node scripts/ci/confine-app.mjs           the gateway, from LGW_BASE_URL, LGW_API_KEY
//                                             and CONFINE_MODEL, with the `local` constraint
//   node scripts/ci/confine-app.mjs --direct  a provider reached directly: the check must
//                                             fail and name it
//
// The gateway variables are not OPENAI_*: Aether reads OPENAI_API_KEY for its direct
// OpenAI provider, and the check is about the endpoint, not that provider.
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';

const direct = process.argv.includes('--direct');
const port = '3990';
const base = `http://127.0.0.1:${port}`;
const dataDir = '/tmp/aether-confine';
const log = `${dataDir}/server.log`;
const env = { ...process.env, NODE_ENV: 'production', AETHER_DATA_DIR: dataDir, PORT: port,
  AETHER_SCHEDULER: '0' };

function need(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const endpoint = direct
  ? { label: 'direct', baseUrl: 'https://api.provider.example/v1', model: 'ci-model',
      headers: { Authorization: 'Bearer not-a-real-key' } }
  : { label: 'gateway', baseUrl: need('LGW_BASE_URL'), model: need('CONFINE_MODEL'),
      headers: { Authorization: `Bearer ${need('LGW_API_KEY')}`, 'x-gateway-constraints': 'local' } };

// The CLI appends a piped stdin to the prompt and reads it to the end: stdin must be
// closed, or it waits forever.
function cli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['dist/cli.cjs', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`the CLI ended with ${code ?? signal}: ${stderr.trim()}\n${stdout.trim()}`));
    });
  });
}

async function healthy() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('the server did not become healthy in 60 s');
}

async function main() {
  mkdirSync(dataDir, { recursive: true });
  const out = openSync(log, 'a');
  const server = spawn('node', ['dist/server.cjs'], { env, stdio: ['ignore', out, out] });
  try {
    await healthy();
    const res = await fetch(`${base}/api/providers/openai-endpoints`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(endpoint),
    });
    if (!res.ok) throw new Error(`endpoint not created: ${res.status} ${await res.text()}`);
    const { endpoint: created } = await res.json();
    const provider = `openai-compat:${created.id}:${endpoint.model}`;

    const stdout = await cli(['--port', port, '--provider', provider, '--json', 'Rispondi solo: ok']);
    const events = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const text = events
      .filter((ev) => ev.event === 'text')
      .map((ev) => String(ev.data?.chunk ?? ''))
      .join('');
    if (!events.some((ev) => ev.event === 'done')) throw new Error('the dispatch did not finish');
    if (!text.trim()) throw new Error('the answer is empty');
    console.log(`aether answered through ${endpoint.label}: ${JSON.stringify(text.trim())}`);
  } catch (err) {
    // The server's own account, to tell a gateway problem from an Aether one.
    console.error(`--- server log\n${readFileSync(log, 'utf8').slice(-8000)}--- end of server log`);
    throw err;
  } finally {
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(`confine-app: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
