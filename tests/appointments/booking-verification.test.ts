import assert from "node:assert/strict";
import test from "node:test";
import { bookingContactHash, bookingVerificationHash } from "../../lib/public-booking/verification.ts";

test("verification hash is scoped to challenge, purpose and server secret", () => {
  const secret = "test-only-not-a-credential";
  const hash = bookingVerificationHash(secret, "code", "challenge-a:123456");
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, bookingVerificationHash(secret, "code", "challenge-b:123456"));
  assert.notEqual(hash, bookingVerificationHash(secret, "email", "challenge-a:123456"));
  assert.notEqual(hash, bookingVerificationHash("different-test-key", "code", "challenge-a:123456"));
});

test("contact proof binds normalized email and phone together", () => {
  assert.equal(bookingContactHash("test", " TEST@example.invalid ", "+905550000001"),
    bookingContactHash("test", "test@example.invalid", "+905550000001"));
  assert.notEqual(bookingContactHash("test", "test@example.invalid", "+905550000001"),
    bookingContactHash("test", "test@example.invalid", "+905550000002"));
});
