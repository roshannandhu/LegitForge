import test from 'node:test';
import assert from 'node:assert/strict';
import { sbAuthHeaders as ioSbAuthHeaders, sb, sbCount, type Env } from '../bot/io';
import { sbAuthHeaders as storeSbAuthHeaders, rest } from '../gateway/store';

// A mock legacy JWT (3 parts separated by dots, starting with eyJ)
const MOCK_LEGACY_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoic3VwYWJhc2UifQ.abcdef1234567890';
// A mock modern opaque Supabase secret key (prefixed with sb_secret_ or sbp_, not a JWT)
const MOCK_MODERN_SECRET_KEY = 'sb_secret_99887766554433221100_abcdef';
const SENSITIVE_PATTERN = /99887766554433221100|abcdef1234567890/;

test('Supabase Authentication Compatibility: Legacy JWT & Modern Secret Keys', async (t) => {
  await t.test('1. sbAuthHeaders: Legacy service-role JWT produces both apikey and Authorization Bearer headers', () => {
    for (const fn of [ioSbAuthHeaders, storeSbAuthHeaders]) {
      const headers = fn(MOCK_LEGACY_JWT);
      assert.equal(headers.apikey, MOCK_LEGACY_JWT, 'apikey header set to legacy JWT');
      assert.equal(headers.authorization, `Bearer ${MOCK_LEGACY_JWT}`, 'Authorization Bearer header set to legacy JWT');
    }
  });

  await t.test('2. sbAuthHeaders: Modern opaque secret key sets apikey and NEVER sends Authorization Bearer', () => {
    for (const fn of [ioSbAuthHeaders, storeSbAuthHeaders]) {
      const headers = fn(MOCK_MODERN_SECRET_KEY);
      assert.equal(headers.apikey, MOCK_MODERN_SECRET_KEY, 'apikey header set to modern secret key');
      assert.equal(headers.authorization, undefined, 'Authorization header is strictly absent for modern secret key');
      assert.ok(!('authorization' in headers), 'authorization property is not present in headers object');
    }
  });

  await t.test('3. sbAuthHeaders: Empty or missing key returns empty headers without throwing', () => {
    for (const fn of [ioSbAuthHeaders, storeSbAuthHeaders]) {
      assert.deepEqual(fn(''), {});
      assert.deepEqual(fn('   '), {});
      // @ts-expect-error test undefined/null safety
      assert.deepEqual(fn(undefined), {});
      // @ts-expect-error test undefined/null safety
      assert.deepEqual(fn(null), {});
    }
  });

  await t.test('4. bot/io.ts sb(): Dispatches requests with legacy JWT using both apikey and Bearer', async () => {
    const originalFetch = globalThis.fetch;
    let interceptedHeaders: Headers | undefined;
    try {
      globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
        interceptedHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify([{ id: 1, name: 'test' }]), { status: 200 });
      };

      const mockEnv: Env = {
        SUPABASE_URL: 'https://test-sb.supabase.co',
        SUPABASE_SECRET_KEY: MOCK_LEGACY_JWT,
      } as unknown as Env;

      const result = await sb(mockEnv, 'GET', 'test_table');
      assert.equal(result.length, 1);
      assert.equal(interceptedHeaders?.get('apikey'), MOCK_LEGACY_JWT);
      assert.equal(interceptedHeaders?.get('authorization'), `Bearer ${MOCK_LEGACY_JWT}`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test('5. bot/io.ts sb(): Dispatches requests with modern secret key WITHOUT Bearer header', async () => {
    const originalFetch = globalThis.fetch;
    let interceptedHeaders: Headers | undefined;
    try {
      globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
        interceptedHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify([{ id: 2, name: 'modern' }]), { status: 200 });
      };

      const mockEnv: Env = {
        SUPABASE_URL: 'https://test-sb.supabase.co',
        SUPABASE_SECRET_KEY: MOCK_MODERN_SECRET_KEY,
      } as unknown as Env;

      const result = await sb(mockEnv, 'GET', 'test_table');
      assert.equal(result.length, 1);
      assert.equal(interceptedHeaders?.get('apikey'), MOCK_MODERN_SECRET_KEY);
      assert.equal(interceptedHeaders?.get('authorization'), null, 'Bearer header must NOT be sent to prevent Kong 401 Invalid JWT');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test('6. bot/io.ts sbCount(): Uses modern secret key without Bearer header', async () => {
    const originalFetch = globalThis.fetch;
    let interceptedHeaders: Headers | undefined;
    try {
      globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
        interceptedHeaders = new Headers(init?.headers);
        return new Response('[]', { status: 200, headers: { 'content-range': '0-0/42' } });
      };

      const mockEnv: Env = {
        SUPABASE_URL: 'https://test-sb.supabase.co',
        SUPABASE_SECRET_KEY: MOCK_MODERN_SECRET_KEY,
      } as unknown as Env;

      const count = await sbCount(mockEnv, 'test_table');
      assert.equal(count, 42);
      assert.equal(interceptedHeaders?.get('apikey'), MOCK_MODERN_SECRET_KEY);
      assert.equal(interceptedHeaders?.get('authorization'), null, 'Bearer header absent');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test('7. gateway/store.ts rest(): Passes modern secret key in apikey and omits Authorization Bearer', async () => {
    let interceptedHeaders: Headers | undefined;
    const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      interceptedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify([{ key: 'poll:1', value: {} }]), { status: 200 });
    };

    const r = rest('https://test-sb.supabase.co', MOCK_MODERN_SECRET_KEY, mockFetch as unknown as typeof fetch);
    const rows = await r('GET', 'wa_auth');
    assert.equal(rows.length, 1);
    assert.equal(interceptedHeaders?.get('apikey'), MOCK_MODERN_SECRET_KEY);
    assert.equal(interceptedHeaders?.get('authorization'), null, 'Bearer header absent in gateway store');
  });

  await t.test('8. Error masking: Sensitive credentials never leak into error messages or logs on failure', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // Simulate Supabase 401 Unauthorized or 403 Forbidden failure
      globalThis.fetch = async () => new Response('{"message": "Unauthorized"}', { status: 401, statusText: 'Unauthorized' });

      const mockEnv: Env = {
        SUPABASE_URL: 'https://test-sb.supabase.co',
        SUPABASE_SECRET_KEY: MOCK_MODERN_SECRET_KEY,
      } as unknown as Env;

      await assert.rejects(
        async () => { await sb(mockEnv, 'GET', 'secure_table'); },
        (err: Error) => {
          assert.ok(!SENSITIVE_PATTERN.test(err.message), 'Error message must not leak the credential');
          assert.equal(err.message, 'supabase GET secure_table: 401');
          return true;
        }
      );

      const mockGatewayFetch = async () => new Response('{"message": "Forbidden"}', { status: 403, statusText: 'Forbidden' });
      const r = rest('https://test-sb.supabase.co', MOCK_MODERN_SECRET_KEY, mockGatewayFetch as unknown as typeof fetch);

      await assert.rejects(
        async () => { await r('GET', 'wa_auth'); },
        (err: Error) => {
          assert.ok(!SENSITIVE_PATTERN.test(err.message), 'Gateway error message must not leak the credential');
          assert.equal(err.message, 'supabase GET wa_auth: 403');
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
