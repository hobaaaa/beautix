import { isLocale } from "@/lib/i18n/constants";
import { verifyTurnstileToken } from "@/lib/security/turnstile";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!body || !isLocale(body.locale)) return fail("invalid", 400);

  const supabase = await createSupabaseServerClient();
  if (body.action === "setup") {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 120) return fail("invalid", 400);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.email_confirmed_at) return fail("signin", 401);
    const { data, error } = await supabase.rpc("start_organization_trial", {
      p_name: name, p_locale: body.locale,
    }).single<{ trial_ends_at: string }>();
    if (error || !data) {
      if (error?.message === "existing_workspace") return fail("existing", 409);
      return fail("failed", 503);
    }
    return NextResponse.json({ endsAt: data.trial_ends_at });
  }

  if (body.action !== "signup" && body.action !== "signin") return fail("invalid", 400);
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = body.password;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== "string" ||
      !password || (body.action === "signup" && password.length < 8)) return fail("invalid", 400);
  if (!await verifyTurnstileToken({ request, token: body.token, expectedAction: "trial_auth" })) {
    return fail("challenge", 400);
  }
  if (body.action === "signin") {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return fail(error.status === 429 ? "limit" : "credentials", error.status === 429 ? 429 : 401);
    return NextResponse.json({ authenticated: true });
  }
  const callback = new URL("/auth/callback", process.env.NEXT_PUBLIC_SITE_URL || request.nextUrl.origin);
  callback.searchParams.set("next", `/${body.locale}/trial`);
  const { data, error } = await supabase.auth.signUp({
    email, password, options: { emailRedirectTo: callback.toString() },
  });
  if (error && error.code !== "user_already_exists") {
    if (error.status === 429) return fail("limit", 429);
    return fail(error.code === "weak_password" ? "weak" : "failed", 400);
  }
  return NextResponse.json({ authenticated: Boolean(data.session) });
}
