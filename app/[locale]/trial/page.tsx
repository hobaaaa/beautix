import { notFound, redirect } from "next/navigation";
import { isLocale } from "@/lib/i18n/constants";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { TrialForm } from "./TrialForm";

export default async function TrialPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    const { data, error } = await supabase.from("org_members").select("org_id")
      .eq("user_id", user.id).limit(1).maybeSingle();
    if (error) throw new Error("Workspace lookup failed");
    if (data) redirect(`/${locale}/admin`);
  }
  return <main className="grid min-h-dvh place-items-center bg-background px-5 py-10">
    <TrialForm locale={locale} verified={Boolean(user?.email_confirmed_at)}
      callbackFailed={(await searchParams).error === "auth_callback_failed"} />
  </main>;
}
