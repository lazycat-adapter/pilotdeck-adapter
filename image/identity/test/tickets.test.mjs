import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tickets } from '../tickets.mjs';

test('single-use tickets do not resolve in other phases or after expiration', () => {
  let now = 100;
  const tickets = new Tickets(() => now);
  const handle = tickets.issue('login',{user:42});
  assert.match(handle,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(tickets.read('enroll',handle),undefined);
  assert.deepEqual(tickets.take('login',handle),{user:42});
  assert.equal(tickets.take('login',handle),undefined);
  const other = tickets.issue('enroll',{user:17});
  now += 600001;
  assert.equal(tickets.take('enroll',other),undefined);
});
