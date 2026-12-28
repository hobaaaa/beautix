import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { tokenFields, verifiedCallback, paytrConfig } from "../../lib/paytr.ts";

const config = { id: "123", key: "demo", salt: "salt", origin: "https://example.org", test: true };
const oid = "AX" + "a".repeat(32);
const details = { oid, email: "demo@example.org", name: "Test User", phone: "123456789",
  ip: "192.0.2.1", address: "Test Street", lang: "en" as const };

test("country, not language, determines the signed amount and currency", () => {
  for (const [country, currency, amount] of [["TR","TL","99000"],["DE","USD","1990"]]) {
    const fields = tokenFields(config, { ...details, country });
    assert.equal(fields.get("iframe_v2"), "1");
    assert.equal(fields.get("iframe_v2_dark"), "1");
    assert.equal(fields.get("currency"), currency);
    assert.equal(fields.get("payment_amount"), amount);
    const basket = fields.get("user_basket")!;
    assert.equal(JSON.parse(Buffer.from(basket, "base64").toString())[0][1], (Number(amount)/100).toFixed(2));
    const signed = "123" + details.ip + oid + details.email + amount + basket + "10" + currency + "1salt";
    assert.equal(fields.get("paytr_token"), createHmac("sha256", config.key).update(signed).digest("base64"));
    assert.equal(fields.has("merchant_key"), false);
    assert.equal(fields.has("merchant_salt"), false);
  }
});

test("reject forged, altered and cross-mode callbacks", () => {
  const fields = new URLSearchParams({ merchant_oid: oid, status: "success", total_amount: "1990",
    payment_amount: "1990", currency: "USD", test_mode: "1",
    hash: createHmac("sha256",config.key).update(oid+"saltsuccess1990").digest("base64") });
  assert.equal(verifiedCallback(config, fields)?.p_total, 1990);
  assert.equal(verifiedCallback({ ...config, test: false }, fields), null);
  fields.set("total_amount","99000");
  assert.equal(verifiedCallback(config, fields), null);
  fields.set("hash","invalid");
  assert.equal(verifiedCallback(config, fields), null);
});

test("test payments require staging and configuration is opt-in", () => {
  const env = process.env;
  try {
    process.env = { NODE_ENV: "test", PAYTR_MERCHANT_ID: config.id, PAYTR_MERCHANT_KEY: config.key,
      PAYTR_MERCHANT_SALT: config.salt, PAYTR_MODE: "test", PAYTR_APP_ORIGIN: config.origin,
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co" };
    assert.equal(paytrConfig(), null);
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fzjhwafufoiqyjxjwgdf.supabase.co";
    assert.equal(paytrConfig()?.test, true);
    process.env.PAYTR_MODE = "live";
    assert.equal(paytrConfig(), null);
  } finally { process.env = env; }
});
