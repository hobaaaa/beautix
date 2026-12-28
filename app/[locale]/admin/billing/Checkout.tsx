"use client";

import Script from "next/script";
import { useRef, useState, type FormEvent } from "react";

type PaytrFrame = HTMLIFrameElement & { iFrameResizer?: { removeListeners(): void } };
type PaytrWindow = Window & {
  iFrameResize?: (options: { checkOrigin: string[] }, frame: HTMLIFrameElement) => void;
};

export function Checkout({ lang, previousCountry }: { lang: "tr" | "en"; previousCountry?: string }) {
  const frame = useRef<PaytrFrame>(null);
  const en = lang === "en";
  const [country, setCountry] = useState(previousCountry ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/paytr/checkout", { method: "POST", body: new FormData(event.currentTarget) });
      if (!response.ok) throw new Error();
      setToken((await response.json()).token);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (token) return (
    <>
      <iframe ref={frame} id="paytriframe" title="PayTR" className="min-h-[780px] w-full border-0"
        src={"https://www.paytr.com/odeme/guvenli/" + encodeURIComponent(token)} />
      <Script src="https://www.paytr.com/js/iframeResizer.min.js?v2"
        onReady={() => {
          const element = frame.current;
          if (element && !element.iFrameResizer) {
            (window as PaytrWindow).iFrameResize?.({ checkOrigin: ["https://www.paytr.com"] }, element);
          }
        }} />
    </>
  );
  const input = "block w-full rounded border bg-background p-2";
  return <form onSubmit={submit} className="space-y-4">
    <input type="hidden" name="lang" value={lang} />
    <p>{en ? "One month. Renew manually when needed." : "Bir aylık abonelik. Süreyi kendiniz yenileyebilirsiniz."}</p>
    <label className="block">{en ? "Billing country code (TR, DE, US…)" : "Fatura ülke kodu (TR, DE, US…)"}
      <input required className={input} name="country" value={country} onChange={e => setCountry(e.target.value.toUpperCase())}
        maxLength={2} pattern="[A-Z]{2}" autoComplete="country" /></label>
    <label className="block">{en ? "Full name" : "Ad soyad"}<input required className={input} name="name" minLength={2} maxLength={60} autoComplete="name" /></label>
    <label className="block">{en ? "Billing address" : "Fatura adresi"}<textarea required className={input} name="address" minLength={5} maxLength={400} autoComplete="street-address" /></label>
    <label className="block">{en ? "Phone" : "Telefon"}<input required className={input} type="tel" name="phone" pattern="\+?[0-9]{7,15}" autoComplete="tel" /></label>
    {error && <p role="alert">{en ? "Could not start payment. Check your details or refresh the page." : "Ödeme başlatılamadı. Bilgileri kontrol edin veya sayfayı yenileyin."}</p>}
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {(["sales", "delivery", "refunds"] as const).map((policy, index) => (
          <a key={policy} href={"https://www.artexo.app/" + lang + "/policies/" + policy}
            target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
            {(en ? ["Sales agreement", "Digital delivery", "Cancellations and refunds"]
              : ["Satış sözleşmesi", "Dijital teslimat", "İptal ve iade"])[index]}
          </a>
        ))}
      </div>
      <label className="flex items-start gap-2">
        <input className="mt-1" type="checkbox" name="acceptTerms" value="yes" required />
        {en ? "I accept these terms and am authorised to purchase for this business."
          : "Bu koşulları kabul ediyorum ve işletme adına satın alma yetkim var."}
      </label>
      <p className="text-muted-foreground">{en ? "Prices include taxes. Full refund within 14 days of the first payment."
        : "Fiyatlara vergiler dahildir. İlk ödemede 14 gün içinde tam iade isteyebilirsiniz."}</p>
    </div>
    <button disabled={busy || country.length !== 2} className="rounded bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50">
      {en ? "Continue to PayTR" : "PayTR ile öde"} {country.length === 2 && (country === "TR" ? "· 990 TL" : en ? "· 19.90 USD" : "· 19,90 USD")}
    </button>
  </form>;
}
