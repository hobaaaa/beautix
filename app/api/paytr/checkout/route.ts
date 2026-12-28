import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { monthlyPrice, paytrConfig, tokenFields } from "@/lib/paytr";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentOrgContext } from "@/lib/supabase/org";

export async function POST(request: Request) {
  const config = paytrConfig();
  if (!config || request.headers.get("origin") !== config.origin) {
    return new Response(null, { status: 403 });
  }
  const context = await getCurrentOrgContext().catch(() => null);
  if (!context?.user.email || !context.user.email_confirmed_at) {
    return new Response(null, { status: 401 });
  }
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "").trim();
  if (field("acceptTerms") !== "yes") return new Response(null, { status: 400 });
  const country = field("country").toUpperCase();
  const name = field("name");
  const address = field("address");
  const phone = field("phone");
  const lang = field("lang") === "en" ? "en" : "tr";
  const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "";
  if (!/^[A-Z]{2}$/.test(country) || !isIP(ip) || name.length < 2 || name.length > 60 ||
      address.length < 5 || address.length > 400 || !/^\+?[0-9]{7,15}$/.test(phone)) {
    return new Response(null, { status: 400 });
  }
  const oid = "AX" + randomUUID().replaceAll("-", "");
  const admin = createSupabaseAdminClient();
  const { error } = await admin.rpc("create_paytr_order", {
    p_oid: oid, p_org: context.orgId, p_buyer: context.user.id, p_country: country, p_test: config.test,
  });
  if (error) return new Response(null, { status: error.code === "42501" ? 403 : 409 });
  const body = tokenFields(config, { oid, country, email: context.user.email, ip, name, address, phone, lang });
  try {
    const response = await fetch("https://www.paytr.com/odeme/api/get-token", {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    if (response.ok && data.status === "success" && typeof data.token === "string" && data.token) {
      return Response.json({ token: data.token }, { headers: { "Cache-Control": "no-store" } });
    }
  } catch {
    // No iframe token was returned to the customer.
  }
  const price = monthlyPrice(country);
  await admin.rpc("settle_paytr_order", {
    p_oid: oid, p_status: "failed", p_total: 0, p_amount: price.amount,
    p_currency: price.currency, p_test: config.test,
  });
  return new Response(null, { status: 502 });
}
