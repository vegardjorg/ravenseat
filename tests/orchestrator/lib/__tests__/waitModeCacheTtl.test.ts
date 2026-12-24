// =============================================================
// waitModeCacheTtl.test.ts: which accounts get the 5 minute prompt cache time (lib/waitMode.js cacheTtlFrom). The other
// rules of that function (the settings, a track's own cache): waitMode.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');

const GATEWAY = 'https://fake-gateway.example.invalid/v1';

describe('the prompt cache time of a work account', () => {
  it.each([
    ['Foundry', { CLAUDE_CODE_USE_FOUNDRY: '1' }],
    ['an auth token', { ANTHROPIC_AUTH_TOKEN: 'fake-token' }],
    ['a gateway', { ANTHROPIC_BASE_URL: GATEWAY }],
    ['a gateway without a scheme', { ANTHROPIC_BASE_URL: 'localhost:8080' }],
    ['a gateway that only looks like Anthropic', { ANTHROPIC_BASE_URL: 'https://anthropic.com.example.invalid' }],
    ['a gateway with Anthropic in the path', { ANTHROPIC_BASE_URL: 'https://example.invalid/api.anthropic.com' }],
    ['an address that cannot be read', { ANTHROPIC_BASE_URL: 'https://' }],
  ])('%s: 5 minutes, and wait.cacheTtlSec still wins', (_what, env) => {
    expect(W.cacheTtlFrom({}, env)).toBe(300);
    expect(W.cacheTtlFrom({ wait: { cacheTtlSec: 3600 } }, env)).toBe(3600);
  });

  it.each([
    ['an empty address', { ANTHROPIC_BASE_URL: '' }],
    ['a blank address', { ANTHROPIC_BASE_URL: '  ' }],
    ["Anthropic's address", { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }],
    ["Anthropic's address with a path and in other case", { ANTHROPIC_BASE_URL: 'https://API.Anthropic.com/v1/' }],
    ["Anthropic's address without a scheme", { ANTHROPIC_BASE_URL: 'api.anthropic.com' }],
    ['Foundry turned off', { CLAUDE_CODE_USE_FOUNDRY: '0' }],
    ['an empty token', { ANTHROPIC_AUTH_TOKEN: '' }],
  ])('%s: the 1 hour default stays', (_what, env) => {
    expect(W.cacheTtlFrom({}, env)).toBe(3600);
  });

  it('the setup and the RUNNING line rule carry a time only, never a value of the variables', () => {
    const setup = W.setupFrom({}, { ANTHROPIC_AUTH_TOKEN: 'fake-token', ANTHROPIC_BASE_URL: GATEWAY });
    expect(setup.cacheTtlSec).toBe(300);
    expect(W.backgroundPays(setup)).toBe(false);
    expect(JSON.stringify(setup)).not.toMatch(/fake-/);
  });
});
