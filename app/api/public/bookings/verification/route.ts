import { randomInt, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getPublicOrganizationBySlug } from "@/app/book/[slug]/queries";
import { validateGuestBookingValues } from "@/lib/public-booking/guest-booking-schema";
import { bookingContactHash, bookingVerificationHash } from "@/lib/public-booking/verification";
import { verificationMessages } from "@/lib/public-booking/verification-messages";
import { createPublicBookingIpHash, getPublicBookingRateLimitSecret, isValidPublicBookingStartedAt } from "@/lib/public-booking/rate-limit";
import { verifyTurnstileToken } from "@/lib/security/turnstile";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  let locale: string | undefined;
  try {
    const text = await request.text();
    if (text.length > 20_000) return NextResponse.json({ error: "Request too large" }, { status: 413 });
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid_body");
    locale = body.locale === "en" ? "en" : "tr";
    const t = verificationMessages(locale);
    const invalid = () => NextResponse.json({ error: t.required }, { status: 400 });
    if (![body.firstName, body.lastName, body.phone, body.email].every(v => typeof v === "string")) return invalid();
    const result = validateGuestBookingValues({ ...body, notes: "", consent: body.consent === true });
    if (!result.isValid || body.website || !isValidPublicBookingStartedAt(body.startedAt)) return invalid();
    if (!await verifyTurnstileToken({ request, token: body.turnstileToken, expectedAction: "public_booking" })) return invalid();
    const org = await getPublicOrganizationBySlug(typeof body.slug === "string" ? body.slug : "");
    if (!org) return invalid();
    const secret = getPublicBookingRateLimitSecret();
    const apiKey = process.env.RESEND_API_KEY;
    if (!secret || !apiKey) throw new Error("configuration_missing");
    const id = randomUUID();
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("reserve_booking_email_challenge", {
      p_id: id, p_org_id: org.id,
      p_contact_hash: bookingContactHash(secret, result.values.email, result.values.phone),
      p_email_hash: bookingVerificationHash(secret, "email", result.values.email),
      p_ip_hash: createPublicBookingIpHash(request, secret),
      p_code_hash: bookingVerificationHash(secret, "code", `${id}:${code}`),
    });
    if (error) throw new Error("verification_storage_failed");
    if (!data) return NextResponse.json({ error: locale === "en" ? "Too many requests. Please wait before requesting another code." : "Çok fazla istek. Yeni kod istemeden önce lütfen bekleyin." }, { status: 429, headers: { "Retry-After": "60" } });
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `booking-verification-${id}` },
      body: JSON.stringify({ from: "Artexo <artexo@denizgokbudak.com>", to: result.values.email,
        subject: t.subject, text: `${t.body}: ${code}\n${locale === "en" ? "Valid for 10 minutes. Ignore this email if you did not request it." : "10 dakika geçerlidir. Bu isteği siz yapmadıysanız e-postayı yok sayın."}` }),
    });
    if (!response.ok) throw new Error("verification_provider_failed");
    return NextResponse.json({ challengeId: id }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // Never log the address, OTP, request body or provider response.
    return NextResponse.json({ error: verificationMessages(locale).unavailable }, { status: 503 });
  }
}
