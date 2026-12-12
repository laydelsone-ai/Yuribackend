import test from 'node:test';
import assert from 'node:assert/strict';
import { requireAuth, requireRoles } from '../src/middleware/auth.js';

function invoke(middleware, req) {
  return new Promise((resolve) => {
    middleware(req, {}, (error) => resolve(error ?? null));
  });
}

test('requireAuth rechaza una petición sin sesión', async () => {
  const error = await invoke(requireAuth, { authFailure: 'no_authorization_header' });
  assert.equal(error?.status, 401);
  assert.equal(error?.code, 'UNAUTHORIZED');
  assert.match(error?.message ?? '', /sin token/i);
});

test('requireAuth permite una petición con sesión validada', async () => {
  const error = await invoke(requireAuth, { auth: { userId: 'test-user', role: 'OWNER' } });
  assert.equal(error, null);
});

test('requireRoles permite el rol requerido y rechaza los demás', async () => {
  const ownerError = await invoke(requireRoles('OWNER'), { auth: { role: 'OWNER' } });
  const workerError = await invoke(requireRoles('OWNER'), { auth: { role: 'WORKER' } });
  assert.equal(ownerError, null);
  assert.equal(workerError?.status, 403);
  assert.equal(workerError?.code, 'FORBIDDEN');
});
