import { createHmac, timingSafeEqual } from "node:crypto";

export function paytrConfig() {
  const { PAYTR_MERCHANT_ID: id, PAYTR_MERCHANT_KEY: key, PAYTR_MERCHANT_SALT: salt,
    PAYTR_MODE: mode, NEXT_PUBLIC_SUPABASE_URL: db, PAYTR_APP_ORIGIN: origin } = process.env;
  if (!id || !key || !salt || !origin || !db || !/^\d+$/.test(id)) return null;
  const staging = db === "https://fzjhwafufoiqyjxjwgdf.supabase.co";
  if (mode === "test" && staging && /^https:\/\/[a-z0-9.-]+$/.test(origin)) {
    return { id, key, salt, origin, test: true };
  }
  if (mode === "live" && !staging && origin === "https://app.artexo.app") {
    return { id, key, salt, origin, test: false };
  }
  return null;
}

type Config = NonNullable<ReturnType<typeof paytrConfig>>;

export function monthlyPrice(country: string) {
  return country === "TR" ? { amount: 99000, currency: "TL" } : { amount: 1990, currency: "USD" };
}

export function tokenFields(config: Config, order: {
  oid: string; country: string; email: string; ip: string; name: string;
  address: string; phone: string; lang: "tr" | "en";
}) {
  const { amount, currency } = monthlyPrice(order.country);
  const title = order.lang === "tr" ? "Artexo 1 aylık abonelik" : "Artexo monthly subscription";
  const basket = Buffer.from(JSON.stringify([[title, (amount / 100).toFixed(2), 1]])).toString("base64");
  const mode = config.test ? "1" : "0";
  const signed = [config.id, order.ip, order.oid, order.email, amount, basket, "1", "0", currency, mode, config.salt].join("");
  const back = config.origin + "/" + order.lang + "/admin/billing";
  return new URLSearchParams({
    merchant_id: config.id, merchant_oid: order.oid, user_ip: order.ip,
    email: order.email, payment_amount: String(amount), currency, user_basket: basket,
    iframe_v2: "1", iframe_v2_dark: "1",
    no_installment: "1", max_installment: "0", test_mode: mode,
    paytr_token: createHmac("sha256", config.key).update(signed).digest("base64"),
    user_name: order.name, user_address: order.address, user_phone: order.phone,
    merchant_ok_url: back, merchant_fail_url: back, timeout_limit: "30", debug_on: "0", lang: order.lang,
  });
}

export function verifiedCallback(config: Config, fields: URLSearchParams) {
  const oid = fields.get("merchant_oid");
  const status = fields.get("status");
  const total = fields.get("total_amount");
  const amount = fields.get("payment_amount");
  const currency = fields.get("currency");
  const mode = fields.get("test_mode") ?? "0";
  if (!oid || !/^AX[0-9a-f]{32}$/.test(oid) || !total || !amount ||
      !/^\d{1,9}$/.test(total) || !/^\d{1,9}$/.test(amount) ||
      (status !== "success" && status !== "failed") ||
      (currency !== "TL" && currency !== "USD") || mode !== (config.test ? "1" : "0")) return null;
  const hash = createHmac("sha256", config.key).update(oid + config.salt + status + total).digest("base64");
  const supplied = Buffer.from(fields.get("hash") ?? "");
  if (supplied.length !== hash.length || !timingSafeEqual(supplied, Buffer.from(hash))) return null;
  return { p_oid: oid, p_status: status, p_total: Number(total), p_amount: Number(amount),
    p_currency: currency, p_test: config.test };
}

export function isPending(createdAt: string) {
  return Date.now() - Date.parse(createdAt) < 30 * 60 * 1000;
}
