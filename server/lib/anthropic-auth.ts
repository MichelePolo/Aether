import { query } from '@anthropic-ai/claude-agent-sdk';
import { resolveClaudeCodeExecutable } from './claude-code-executable';

type AuthMode = 'oauth' | 'apikey' | 'none';

// Windows può richiedere più tempo al cold-start e in ufficio la rete passa
// spesso da un proxy: timeout più generosi evitano falsi 'none' al boot.
const isWindows = process.platform === 'win32';
const SDK_PROBE_TIMEOUT_MS = isWindows ? 12_000 : 5_000;

export async function detectAnthropicAuth(): Promise<AuthMode> {
  if (typeof process.env.ANTHROPIC_API_KEY === 'string' && process.env.ANTHROPIC_API_KEY.length > 0) {
    return 'apikey';
  }
  // The probe sends a request to Anthropic. AETHER_ANTHROPIC_OAUTH=0 turns the Claude
  // login off, so a deployment that must reach models only through a gateway (an
  // OpenAI-compatible endpoint) never contacts Anthropic on its own.
  if (process.env.AETHER_ANTHROPIC_OAUTH === '0') {
    return 'none';
  }

  // Do not gate OAuth on an external `claude` command being on PATH. Explorer-
  // launched Windows apps inherit a different PATH from npm/Git Bash, while the
  // Agent SDK bundled with Aether can itself load the user's Claude Code OAuth
  // credentials. The actual SDK probe is the authoritative test.
  const probeOk = await probeOAuth();
  return probeOk ? 'oauth' : 'none';
}

type ProbeEvent = { type?: string; subtype?: string; error?: unknown; is_error?: unknown };

// Assistant errors that Anthropic returns only after it has accepted the credentials:
// the login works, the request did not (a subscription over its usage limit, for
// one). Login errors, 'unknown' and values added by later SDKs are negative.
const ERRORS_AFTER_LOGIN = new Set([
  'rate_limit',
  'overloaded',
  'server_error',
  'invalid_request',
  'model_not_found',
  'max_output_tokens',
]);

// The SDK emits `system` messages (init, hooks) before it talks to Anthropic, so
// the first event says nothing about the login: without credentials the stream is
// `system/init`, then an `assistant` message with `error: 'authentication_failed'`,
// then an error `result`. Only an answer from the model, or the turn's `result`,
// decides; anything else keeps the probe waiting.
function probeVerdict(msg: ProbeEvent): boolean | undefined {
  switch (msg.type) {
    case 'assistant':
      return typeof msg.error !== 'string' || ERRORS_AFTER_LOGIN.has(msg.error);
    case 'auth_status':
      return typeof msg.error === 'string' ? false : undefined;
    case 'result':
      return msg.subtype === 'success' && msg.is_error !== true;
    default:
      return undefined;
  }
}

async function probeOAuth(): Promise<boolean> {
  const aborter = new AbortController();
  const claudeCodeExecutable = resolveClaudeCodeExecutable();
  // The first verdict wins. Leaving a `for await` loop runs the SDK's cleanup, which
  // waits for the CLI to finish the turn and exit (seconds after the answer), so the
  // verdict is settled before the loop is left and the CLI is then aborted.
  let settle!: (ok: boolean) => void;
  const verdict = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const timer = setTimeout(() => settle(false), SDK_PROBE_TIMEOUT_MS);

  void (async () => {
    try {
      const iter = query({
        prompt: 'ping',
        options: {
          model: 'claude-haiku-4-5',
          maxTurns: 1,
          allowedTools: [],
          abortController: aborter,
          ...(claudeCodeExecutable
            ? { pathToClaudeCodeExecutable: claudeCodeExecutable }
            : {}),
        },
      } as Parameters<typeof query>[0]);
      for await (const ev of iter) {
        const decided = probeVerdict(ev as ProbeEvent);
        if (decided !== undefined) {
          settle(decided);
          break;
        }
      }
    } catch {
      // An SDK error (no login, aborted, CLI missing) is a negative verdict.
    }
    settle(false);
  })();

  try {
    return await verdict;
  } finally {
    clearTimeout(timer);
    aborter.abort();
  }
}
