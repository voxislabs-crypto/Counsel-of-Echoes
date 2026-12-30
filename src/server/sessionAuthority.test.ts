import test from "node:test";
import assert from "node:assert/strict";
import { LocalSessionAuthority } from "./sessionAuthority.js";

test("local sessions issue distinct session identities for the provisioned user", () => {
  const authority = new LocalSessionAuthority("kai-local-user");
  const first = authority.issue();
  const second = authority.issue();

  assert.equal(first.identity.userId, "kai-local-user");
  assert.notEqual(first.identity.sessionId, second.identity.sessionId);
  assert.notEqual(first.cookieValue, second.cookieValue);
  assert.notEqual(first.csrfToken, second.csrfToken);
  assert.deepEqual(authority.resolve(first.cookieValue), first.identity);
  assert.deepEqual(authority.resolve(second.cookieValue), second.identity);
});

test("session resolution rejects malformed, tampered, and unknown cookies", () => {
  const authority = new LocalSessionAuthority();
  const issued = authority.issue();
  const [sessionId, secret] = issued.cookieValue.split(".");

  assert.equal(authority.resolve(undefined), undefined);
  assert.equal(authority.resolve("malformed"), undefined);
  assert.equal(authority.resolve(`${sessionId}.${"0".repeat(64)}`), undefined);
  assert.equal(authority.resolve(`${sessionId}.${secret.slice(1)}0`), undefined);
});

test("CSRF tokens are bound to the exact session and user", () => {
  const authority = new LocalSessionAuthority();
  const first = authority.issue();
  const second = authority.issue();

  assert.equal(authority.verifyCsrf(first.identity, first.csrfToken), true);
  assert.equal(authority.verifyCsrf(first.identity, second.csrfToken), false);
  assert.equal(authority.verifyCsrf(second.identity, first.csrfToken), false);
  assert.equal(authority.verifyCsrf(first.identity, undefined), false);
});

test("revoked sessions cannot be resolved or used for CSRF validation", () => {
  const authority = new LocalSessionAuthority();
  const issued = authority.issue();

  authority.revoke(issued.identity);

  assert.equal(authority.resolve(issued.cookieValue), undefined);
  assert.equal(authority.verifyCsrf(issued.identity, issued.csrfToken), false);
});

test("expired sessions are rejected", () => {
  let now = 1_800_000_000_000;
  const authority = new LocalSessionAuthority("kai-local-user", 60_000, () => now);
  const issued = authority.issue();

  now += 60_001;

  assert.equal(authority.resolve(issued.cookieValue), undefined);
  assert.equal(authority.verifyCsrf(issued.identity, issued.csrfToken), false);
});

test("invalid user IDs and session lifetimes are rejected", () => {
  assert.throws(() => new LocalSessionAuthority("x"));
  assert.throws(() => new LocalSessionAuthority("valid-user", 1000));
});
