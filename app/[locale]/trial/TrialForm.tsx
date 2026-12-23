"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ArtexoBrand } from "@/components/brand/ArtexoBrand";
import { TurnstileWidget } from "@/components/security/TurnstileWidget";
import type { Locale } from "@/lib/i18n/constants";

const copy = {
  tr: {
    title: "14 günlük ücretsiz deneme", setup: "İşletmenizi kurun", signin: "Kuruluma devam et",
    intro: "Kart gerekmez. Denemeniz işletmeniz kurulunca başlar.", email: "E-posta", password: "Şifre",
    name: "İşletme adı", signup: "Hesap oluştur", start: "Denemeyi başlat", resume: "Hesabım var",
    check: "E-postanızdaki doğrulama bağlantısını açın. Hesabınızı doğruladıysanız aşağıdan giriş yapabilirsiniz.",
    ready: "Denemenizin bitiş tarihi", panel: "İşletme paneline git", wait: "Lütfen bekleyin…",
    invalid: "Alanları kontrol edin. Yeni hesap şifresi en az 8 karakter olmalı.",
    challenge: "Güvenlik doğrulamasını tekrar deneyin.", signinRequired: "Devam etmek için yeniden giriş yapın.",
    credentials: "E-posta ve şifrenizi kontrol edin ve hesabınızın doğrulandığından emin olun.",
    limit: "Çok fazla istek gönderildi. Biraz sonra tekrar deneyin.", weak: "Daha güçlü bir şifre seçin.",
    failed: "İşlem tamamlanamadı. Tekrar deneyin.", existing: "Bu hesabın zaten bir işletmesi var.",
    callback: "Bağlantı ile oturum açılamadı. E-postanızı doğruladıysanız giriş yaparak devam edin.",
  },
  en: {
    title: "14-day free trial", setup: "Set up your business", signin: "Continue setup",
    intro: "No card required. Your trial begins when your workspace is ready.", email: "Email", password: "Password",
    name: "Business name", signup: "Create account", start: "Start trial", resume: "I have an account",
    check: "Open the verification link in your email. If you already verified your account, sign in below.",
    ready: "Your trial ends on", panel: "Open business dashboard", wait: "Please wait…",
    invalid: "Check the fields. New passwords must have at least 8 characters.",
    challenge: "Please try the security check again.", signinRequired: "Please sign in again to continue.",
    credentials: "Check your email and password and make sure your account is verified.",
    limit: "Too many requests. Please try again later.", weak: "Choose a stronger password.",
    failed: "Could not complete this step. Please try again.", existing: "This account already has a workspace.",
    callback: "The link could not sign you in. If your email is verified, sign in to continue.",
  },
};

export function TrialForm({ locale, verified, callbackFailed }: { locale: Locale; verified: boolean; callbackFailed: boolean }) {
  const t = copy[locale];
  const router = useRouter();
  const [step, setStep] = useState<"signup" | "signin" | "setup">(verified ? "setup" : callbackFailed ? "signin" : "signup");
  const [notice, setNotice] = useState(callbackFailed ? t.callback : "");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [reset, setReset] = useState(0);
  const [end, setEnd] = useState("");
  const panel = `/${locale}/admin`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/trial", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...Object.fromEntries(fields), action: step, locale, token }) });
      const data = await res.json();
      if (!res.ok) {
        if (data.error === "signin") { setStep("signin"); setNotice(t.signinRequired); }
        else if (data.error === "existing") { setNotice(t.existing); router.refresh(); }
        else setNotice(({ invalid: t.invalid, credentials: t.credentials, weak: t.weak, limit: t.limit,
          challenge: t.challenge } as Record<string, string>)[data.error] || t.failed);
      } else if (step === "setup") setEnd(data.endsAt);
      else if (data.authenticated) { setStep("setup"); router.refresh(); }
      else { setStep("signin"); setNotice(t.check); }
    } catch { setNotice(t.failed); }
    finally { setBusy(false); setToken(""); setReset(n => n + 1); }
  }

  const input = "mt-1 w-full rounded-xl border border-border bg-background px-4 py-3";
  return <section className="w-full max-w-md space-y-5 rounded-3xl border border-border bg-card p-7 text-card-foreground">
    <ArtexoBrand />
    <h1 className="text-2xl font-semibold">{step === "setup" ? t.setup : step === "signin" ? t.signin : t.title}</h1>
    {end ? <><p>{t.ready} <time dateTime={end}>{new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(end))}</time></p>
      <Link href={panel} className="underline">{t.panel}</Link></> :
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted-foreground">{t.intro}</p>
        {step === "setup" ? <label className="block">{t.name}<input className={input} name="name" required maxLength={120} autoComplete="organization" /></label> :
          <><label className="block">{t.email}<input className={input} name="email" type="email" required autoComplete="email" /></label>
          <label className="block">{t.password}<input key={step} className={input} name="password" type="password" required
            minLength={step === "signup" ? 8 : 1} autoComplete={step === "signup" ? "new-password" : "current-password"} /></label>
          <TurnstileWidget action="trial_auth" token={token} onTokenChange={setToken} resetKey={reset}
            loadFailedMessage={t.challenge} pendingMessage={t.wait} /></>}
        {notice && <p role="status">{notice}</p>}
        <button disabled={busy} className="w-full rounded-xl bg-blue-600 px-4 py-3 font-medium text-white disabled:opacity-50">
          {busy ? t.wait : step === "setup" ? t.start : step === "signin" ? t.signin : t.signup}</button>
        {step !== "setup" && <button type="button" disabled={busy} className="underline" onClick={() => {
          setStep(step === "signup" ? "signin" : "signup"); setNotice(""); setToken(""); setReset(n => n + 1);
        }}>{step === "signup" ? t.resume : t.signup}</button>}
      </form>}
  </section>;
}
