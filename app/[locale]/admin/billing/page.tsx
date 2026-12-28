import { notFound } from "next/navigation";
import { isLocale } from "@/lib/i18n/constants";
import { isPending, paytrConfig } from "@/lib/paytr";
import { getCurrentOrgContext } from "@/lib/supabase/org";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { Checkout } from "./Checkout";

export default async function Billing({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const config = paytrConfig();
  if (!config || !isLocale(locale)) notFound();
  const { orgId, user, supabase } = await getCurrentOrgContext();
  const admin = createSupabaseAdminClient();
  const { data: trial } = await admin.from("organization_trials").select("org_id")
    .eq("org_id", orgId).eq("owner_user_id", user.id).maybeSingle();
  const { data: member } = await supabase.from("org_members").select("role")
    .eq("org_id", orgId).eq("user_id", user.id).eq("role", "admin").maybeSingle();
  if (!trial || !member) notFound();
  const { data: order, error } = await admin.from("paytr_orders")
    .select("status,created_at,country,refunded_at").eq("org_id", orgId).eq("test_mode", config.test)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("Billing unavailable");
  const { data: access } = await supabase.rpc("get_organization_access", { p_org_id: orgId }).single<{ access_ends_at: string | null }>();
  const en = locale === "en";
  const status = order?.refunded_at ? (en ? "Payment refunded" : "Ödeme iade edildi")
    : order?.status === "success" ? (en ? "Payment confirmed" : "Ödeme doğrulandı")
    : order?.status === "failed" ? (en ? "Payment failed" : "Ödeme başarısız")
    : order ? (en ? "Waiting for PayTR confirmation" : "PayTR doğrulaması bekleniyor") : null;
  const pending = order?.status === "pending" && isPending(order.created_at);
  return <section className="mx-auto max-w-2xl space-y-4 rounded-xl border p-5">
    <h1 className="text-xl font-semibold">{en ? "Artexo subscription" : "Artexo aboneliği"}</h1>
    {config.test && <p className="font-semibold">{en ? "Test mode" : "Test modu"}</p>}
    {status && <p role="status">{status}</p>}
    {access?.access_ends_at && <p>{en ? "Access until" : "Erişim bitişi"} {new Date(access.access_ends_at).toLocaleString(locale, { timeZone: "Europe/Istanbul" })}</p>}
    {pending ? <a className="underline" href={ "/" + locale + "/admin/billing" }>{en ? "Check again" : "Tekrar kontrol et"}</a>
      : <Checkout lang={locale} previousCountry={order?.country} />}
  </section>;
}
