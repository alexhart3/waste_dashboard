import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { signIn, restoreSession, fetchBackend, SignInRequiredError, ServerOfflineError } from '../authApi.ts';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const signal = () => new AbortController().signal;

test('API callers can read actionable server error details instead of losing them to an offline message', async () => {
    globalThis.fetch = async () => Response.json({ detail: 'Schedule table is missing. Run backend/schedule_schema.sql in Supabase.' }, { status: 503 });
    const response = await fetchBackend('/schedule');
    assert.equal(response.status, 503);
    assert.match((await response.json()).detail, /schedule_schema/);
});

test('login fails on outages or rejected credentials', async () => {
    for (const status of [401, 403, 429, 503]) {
        globalThis.fetch = async () => new Response('', { status });
        await assert.rejects(signIn('admin', 'admin123'));
    }
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(signIn('admin', 'admin123'), ServerOfflineError);
});

test('online login and restore use the server session', async () => {
    const online = { token: 'signed-token', username: 'admin', expiresAt: Date.now() + 10000 };
    globalThis.fetch = async (url, options) => {
        if (url.endsWith('/auth/session')) assert.equal(options.headers.Authorization, 'Bearer signed-token');
        return Response.json(online);
    };
    assert.deepEqual(await signIn('admin', 'admin123'), online);
    assert.deepEqual(await restoreSession(online.token, signal()), online);
});

test('legacy offline tokens cannot restore a server session', async () => {
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('Unexpected request'); };
    for (const token of ['demo-admin:1', 'demo-admin:NaN', 'offline-admin:123']) {
        await assert.rejects(restoreSession(token, signal()), SignInRequiredError);
    }
    assert.equal(requests, 0);
});

test('cancelled login requests propagate the cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    globalThis.fetch = async () => { throw controller.signal.reason; };
    await assert.rejects(signIn('admin', 'admin123', controller.signal), { name: 'AbortError' });
});
