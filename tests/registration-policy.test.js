import test from 'node:test';
import assert from 'node:assert/strict';
import { isRegistrationAllowed } from '../server/api/_lib/registration-policy.js';

test('registration is allowed when no site policy has been saved', () => {
  assert.equal(isRegistrationAllowed({}), true);
});

test('registration is blocked when the administrator disables it', () => {
  assert.equal(isRegistrationAllowed({ allowRegistrations: 'false' }), false);
});

test('registration policy accepts boolean JSONB values', () => {
  assert.equal(isRegistrationAllowed({ allowRegistrations: false }), false);
  assert.equal(isRegistrationAllowed({ allowRegistrations: true, maintenanceMode: false }), true);
});

test('registration is blocked during maintenance mode', () => {
  assert.equal(isRegistrationAllowed({ allowRegistrations: 'true', maintenanceMode: 'true' }), false);
});
