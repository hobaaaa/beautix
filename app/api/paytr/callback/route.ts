import { paytrConfig, verifiedCallback } from "@/lib/paytr";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(request: Request) {
  const config = paytrConfig();
  if (!config) return new Response("Unavailable", { status: 503 });
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
    return new Response("Invalid request", { status: 400 });
  }
  const fields = new URLSearchParams(await request.text());
  const result = verifiedCallback(config, fields);
  if (!result) return new Response("Invalid notification", { status: 400 });
  const { error } = await createSupabaseAdminClient().rpc("settle_paytr_order", result);
  if (error) return new Response("Settlement failed", { status: 503 });
  return new Response("OK", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
