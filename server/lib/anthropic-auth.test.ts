import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const querySpy = vi.fn();
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...args: unknown[]) => querySpy(...args),
}));

import { detectAnthropicAuth } from './anthropic-auth';

beforeEach(() => {
  querySpy.mockReset();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AETHER_ANTHROPIC_OAUTH;
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AETHER_ANTHROPIC_OAUTH;
});

describe('detectAnthropicAuth', () => {
  it("returns 'none' when the bundled SDK cannot use OAuth", async () => {
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("returns 'apikey' when ANTHROPIC_API_KEY is set", async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    const result = await detectAnthropicAuth();
    expect(result).toBe('apikey');
    expect(querySpy).not.toHaveBeenCalled();
  });

  it("returns 'none' without probing when AETHER_ANTHROPIC_OAUTH=0", async () => {
    process.env.AETHER_ANTHROPIC_OAUTH = '0';
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'pong' }] } };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
    expect(querySpy).not.toHaveBeenCalled();
  });

  it("still returns 'apikey' with AETHER_ANTHROPIC_OAUTH=0 when ANTHROPIC_API_KEY is set", async () => {
    process.env.AETHER_ANTHROPIC_OAUTH = '0';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    const result = await detectAnthropicAuth();
    expect(result).toBe('apikey');
    expect(querySpy).not.toHaveBeenCalled();
  });

  it("returns 'oauth' when the bundled SDK probe succeeds", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'pong' }] } };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('oauth');
  });

  it("returns 'none' when the SDK probe throws", async () => {
    querySpy.mockImplementation(() => (async function* () {
      throw new Error('AuthenticationError');
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("returns 'none' when SDK yields an assistant message with error field", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'assistant', error: 'authentication_failed', message: { content: [] } };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  // Without a Claude login the SDK still starts: the stream opens with system
  // messages and only then reports the failure. The probe must not stop at the
  // first event.
  it("returns 'none' when system/init comes before the authentication error", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'init', apiKeySource: 'none' };
      yield { type: 'assistant', error: 'authentication_failed', message: { content: [] } };
      yield { type: 'result', subtype: 'success', is_error: true };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("returns 'oauth' when the model answers after the system messages", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'hook_started' };
      yield { type: 'system', subtype: 'init', apiKeySource: 'none' };
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'pong' }] } };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('oauth');
  });

  // A Claude subscription over its usage limit is still a working login: hiding the
  // provider would be wrong, the rate-limit error shows up when it is used.
  it("returns 'oauth' when the answer is a rate-limit error", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'init' };
      yield { type: 'assistant', error: 'rate_limit', message: { content: [] } };
      yield { type: 'result', subtype: 'success', is_error: true };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('oauth');
  });

  it("returns 'none' on an unknown assistant error", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'assistant', error: 'unknown', message: { content: [] } };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("returns 'oauth' on a successful result even without an assistant message", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'init' };
      yield { type: 'result', subtype: 'success', is_error: false };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('oauth');
  });

  it("returns 'none' on an error result", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'init' };
      yield { type: 'result', subtype: 'success', is_error: true };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("returns 'none' on an auth_status error", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'init' };
      yield { type: 'auth_status', isAuthenticating: false, output: [], error: 'Not logged in' };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("returns 'none' when the stream ends with system messages only", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'system', subtype: 'init' };
      yield { type: 'system', subtype: 'hook_response' };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  });

  it("passes abortController (not abortSignal) to the SDK so cancellation actually fires", async () => {
    querySpy.mockImplementation(() => (async function* () {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'pong' }] } };
    })());
    await detectAnthropicAuth();
    const arg = querySpy.mock.calls[0][0] as { options: Record<string, unknown> };
    expect(arg.options.abortController).toBeInstanceOf(AbortController);
    expect(arg.options.abortSignal).toBeUndefined();
    expect(arg.options.pathToClaudeCodeExecutable).toEqual(expect.any(String));
  });

  it("returns 'none' when SDK probe hangs past 5s timeout", async () => {
    querySpy.mockImplementation(() => (async function* () {
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      yield { type: 'assistant', message: { content: [] } };
    })());
    const result = await detectAnthropicAuth();
    expect(result).toBe('none');
  }, 10_000);
});
