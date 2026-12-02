# Artexo Production Deploy Checklist

Bu dokuman production deploy oncesi son kontrol listesidir. Gercek secret degerleri bu dosyaya yazilmamalidir.

## Vercel

- Production build komutu: `npm.cmd run build`
- Runtime: Varsayilan Next.js Node/server runtime korunmali. Supabase, Resend ve cron route'lari Edge Runtime'a tasinmamalidir.
- GitHub entegrasyonu ve deploy komutu mevcut haliyle korunmali.
- Vercel dashboard'da Production environment icin gerekli env degerlerinin tanimli oldugu kontrol edilmeli.
- Preview ve Production env degerleri ayrilmali; production secret'lari yalnizca Production ortaminda kullanilmalidir.
- Vercel region koddan kesin dogrulanamadi. Supabase region'a yakin bir Vercel region secildigi dashboard'dan manuel kontrol edilmelidir.

## Environment Variables

Kodda kullanilan env isimleri:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SECRET_KEY`
- `RESEND_API_KEY`
- `CRON_SECRET`
- `BOOKING_RATE_LIMIT_SECRET`
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
- `TURNSTILE_SECRET_KEY`
- `NEXT_PUBLIC_SITE_URL`
- `VERCEL_URL`
- `NODE_ENV`

Kontrol:

- `NEXT_PUBLIC_SUPABASE_URL` ve `NEXT_PUBLIC_SUPABASE_ANON_KEY` public client kullanimi icindir.
- `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `CRON_SECRET`, `BOOKING_RATE_LIMIT_SECRET` ve `TURNSTILE_SECRET_KEY` server-side kalmalidir.
- `BOOKING_RATE_LIMIT_SECRET` Production ortaminda tanimli olmalidir; eksikse public booking create endpoint'i fail-closed davranir.
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY` public site key oldugu icin client bundle'a gidebilir.
- `TURNSTILE_SECRET_KEY` Cloudflare Siteverify icin kullanilir ve client bundle'a gitmemelidir.
- `NEXT_PUBLIC_SITE_URL` production domain olmalidir. Yoksa invite reset linkleri Vercel'in `VERCEL_URL` degerine duser.
- `.env*` dosyalari `.gitignore` icinde ignore ediliyor.
- Repo taramasinda gercek secret degeri commitlenmis tracked env dosyasi bulunmadi. `README.md` yalnizca placeholder env isimleri iceriyor.
- Vercel dashboard'da bu env'lerin Development yerine Production ortaminda da tanimli oldugu manuel kontrol edilmelidir.

## Supabase Migrations

Production'a migrationlar dependency sirasina gore uygulanmalidir. Uygulanip uygulanmadigi koddan varsayilmamalidir.

Sira:

1. `20260626_admin_performance_indexes.sql`
2. `20260626_staff_appointments_architecture.sql`
3. `20260626_staff_appointment_types_delete_policy.sql`
4. `20260710_staff_delete_policy.sql`
5. `20260711_clients_management.sql`
6. `20260711_customer_auth_identity.sql`
7. `20260713_appointment_lifecycle_statuses.sql`
8. `20260713_organization_profiles.sql`
9. `20260713_customer_booking_availability.sql`
10. `20260713_customer_cancel_appointment.sql`
11. `20260713_notification_jobs.sql`
12. `20260713_business_booking_notification.sql`
13. `20260713_notification_job_claiming.sql`
14. `20260713_notification_reminder_jobs.sql`
15. `20260713_notification_logs.sql`
16. `20260717_notification_logs_admin_select_policy.sql`
17. `20260717_performance_indexes_and_busy_slots.sql`
18. `20260718_organization_public_slug.sql`
19. `20260718_public_booking_services.sql`
20. `20260718_public_booking_availability.sql`
21. `20260718_public_booking_create.sql`
22. `20260718_public_booking_rate_limit.sql`

Production'da bulunmasi gereken kritik nesneler:

- `appointment_status` enum degerleri: `confirmed`, `cancelled`, `completed`, `no_show`
- Staff bazli appointment overlap constraint
- `get_customer_staff_busy_appointments`
- `cancel_customer_appointment`
- `notification_jobs`
- `claim_due_notification_jobs`
- `enqueue_booking_confirmation_notification_job`
- `enqueue_appointment_reminder_notification_job`
- `enqueue_business_booking_notification_job`
- `notification_logs`
- `notification_logs_org_members_select` policy
- Performance indexleri ve busy slots RPC guncellemesi
- Public booking slug, services, availability, create ve rate-limit RPC'leri

RLS kontrol:

- RLS production tablolarinda aktif olmalidir.
- Customer'a `notification_jobs` veya `notification_logs` genel read/write yetkisi acilmamalidir.
- Production DB'ye destructive reset veya seed uygulanmamalidir.
- Demo data seed otomatik uygulanmaz. Gerekirse yalnizca kontrollu demo organization uzerinde `DEMO_DATA_GUIDE.md` adimlariyla manuel calistirilir.

## Supabase Auth

Supabase Auth URL Configuration manuel kontrol edilmeli:

- Site URL production domain olmali.
- Redirect URL listesinde production domain icin gerekli path'ler olmali:
  - `/auth/callback`
  - `/reset-password`
  - `/login`
  - `/customer/login`
- Localhost redirect'leri development icin kalabilir ama production akislarini engellememelidir.
- Customer public signup acilmamali.
- Admin/customer auth ayrimi korunmali.

Kod kontrolu:

- `auth/callback` artik protocol-relative veya backslash iceren `next` degerlerini kabul etmiyor.
- Forgot/reset password donus path'i yalnizca `/login` veya `/customer/login` olarak normalize ediliyor.

## Supabase Cron

Cron gereksinimleri:

- Supabase tarafinda `pg_cron` ve HTTP request icin gerekli extension/entegrasyonlar aktif olmalidir.
- Cron job aktif olmali.
- Schedule: `*/5 * * * *`
- Method: `POST`
- URL: `https://<production-domain>/api/cron/notifications`
- Header: `Authorization: Bearer <CRON_SECRET>`
- Supabase Cron icin Resend API key gerekmez.
- Supabase tarafinda `CRON_SECRET` yalnizca request header icin kullanilmalidir.

Cron endpoint testi:

```bash
curl -i -X POST https://<production-domain>/api/cron/notifications
```

Beklenen: `401`

```bash
curl -i -X POST https://<production-domain>/api/cron/notifications \
  -H "Authorization: Bearer <CRON_SECRET>"
```

Uyari: Dogru secret ile test pending job'lari gercekten isleyebilir. Production'da kontrollu test appointment/job kullanin.

## Resend/DNS

- Gonderen: `Artexo <artexo@denizgokbudak.com>`
- `RESEND_API_KEY` yalnizca server-side env olarak tanimli olmali.
- Worker desteklenen bildirim tiplerini isliyor:
  - `booking_confirmation`
  - `appointment_reminder`
  - `business_booking_notification`
- Email gonderimi build sirasinda tetiklenmez; yalnizca cron worker icinde calisir.

Manuel DNS kontrol:

- Resend domain verification tamam mi?
- SPF kaydi dogru mu?
- DKIM kaydi dogru mu?
- DMARC kaydi var mi ve hata uretmiyor mu?

## Domain/PWA

- Manifest `start_url` ve `scope`: `/`
- HTTPS production PWA icin zorunludur.
- Production domain uzerinde manuel kontrol:
  - `/manifest.webmanifest`
  - `/sw.js`
  - `/icons/icon-192x192.png`
  - `/icons/icon-512x512.png`
  - iOS Safari install yonlendirmesi
  - iOS Chrome manuel install yonlendirmesi
  - Standalone launch

## Smoke Tests

Production test verileri gercek musteri kayitlarini etkilememelidir. Test sonunda demo musteri/personel/hizmet kayitlari pasife alinmalidir; appointment delete is kurallari zorlanmamalidir.

| Test | Beklenen Sonuc |
| --- | --- |
| Root sayfa | Oturum yoksa giris turu secimi gorunur. |
| Admin login | Basarili giris `/admin` paneline yonlendirir. |
| Customer login | Basarili giris `/customer` paneline yonlendirir. |
| Logout | Ilgili kullanici oturumu kapanir ve giris ekranina doner. |
| Admin organization context | Admin yalnizca kendi organizasyon verilerini gorur. |
| Client olusturma | Yeni aktif musteri kendi organizasyonunda olusur. |
| Customer daveti | Davet/reset emaili gonderilir, ham hata UI'da gorunmez. |
| Password setup | Customer sifresini belirler ve `/customer/login` ile girer. |
| Service/staff secimi | Yalnizca aktif hizmet/personel secilebilir. |
| Customer booking | Tarih, personel, slot ve confirm akisi calisir. |
| Public booking | `/book/[slug]` uzerinden guest randevu olusur. |
| Public booking rate limit | Honeypot, minimum submit suresi ve fazla deneme durumunda booking olusmadan 429 doner. |
| Turnstile | Isletme girisi, musteri girisi, sifremi unuttum ve public booking submit akislari guvenlik dogrulamasindan gecer. |
| Slot availability | Dolu slotlar ve gecmis saatler gorunmez. |
| Appointment confirmation | Appointment `confirmed` olusur. |
| Customer appointments | Customer sadece kendi randevularini gorur. |
| Customer cancel | Gelecek confirmed randevu iptal edilebilir. |
| Admin lifecycle | Gecmis confirmed randevu `completed` veya `no_show` yapilabilir. |
| Booking confirmation email | Customer'a randevu onay emaili gider. |
| Business notification email | Isletme emailine yeni randevu bildirimi gider. |
| Reminder job | 24 saatten uzak randevu icin reminder job olusur. |
| Cron claim/send | Cron pending job'lari isler, response hassas veri dondurmez. |
| Notification logs | Admin bildirim loglari kendi organizasyonunda gorunur. |
| Mobil PWA | Manifest, service worker ve standalone acilis calisir. |

## Public Booking Smoke Tests

Bu testler kontrollu demo organization ile yapilmalidir. Gercek musteri verisi kullanilmamalidir.

| Test | Beklenen Sonuc |
| --- | --- |
| Public slug | `/book/<slug>` acilir ve isletme adi gorunur. |
| Aktif hizmetler | Aktif hizmetler listelenir. |
| Pasif hizmetler | Pasif hizmetler listelenmez. |
| Personel secimi | Tek personel otomatik secilir, birden fazla personel varsa secim gorunur. |
| Slotlar | Dolu, gecmis ve mesai disi slotlar gorunmez. |
| Guest form | Ad, soyad, telefon, e-posta ve onay zorunlu alanlari calisir. |
| Appointment create | Basarili submit sonrasi appointment `confirmed` olusur. |
| Turnstile | Public booking formunda Turnstile tamamlanmadan POST kabul edilmez. |
| Notification jobs | `booking_confirmation` ve `business_booking_notification` joblari olusur; 24+ saat varsa `appointment_reminder` olusur. |
| Success sayfasi | Success sayfasi acilir ve hassas veri gostermez. |
| Rate limit | Honeypot, minimum submit suresi ve fazla denemede booking olusmadan request reddedilir. |
| Website link | Test web sitesindeki “Online Randevu Al” butonu dogru slug sayfasina gider. |

Detayli manuel public booking testleri icin:

- [docs/PUBLIC_BOOKING_E2E_CHECKLIST.md](./PUBLIC_BOOKING_E2E_CHECKLIST.md)

## Rollback Notes

### 2026-12-02 Güvenlik Güncellemesi

Bu sürüm uygulama ve veritabanı değişikliklerini birlikte gerektirir. Sadece deploy veya sadece migration yeterli değildir.

1. Önce izole test projesinde mevcut migration sırasının ardından `20261202_booking_security.sql` ve `20261202_notification_reliability.sql` dosyalarını bu sırayla uygulayın.
2. Production geçişini kısa, kontrollü bir bakım aralığında yapın. Cron'u duraklatın ve çalışan worker'ın bitmesini bekleyin. Public booking linklerini bu aralıkta test kullanıcılarına açmayın.
3. Aynı iki migration'ı production'a uygulayın, hemen ardından bu sürümü deploy edin. Eski public booking API'si yeni RPC izinleriyle çalışmaz; sıfır kesintili geçiş varsayılmamalıdır.
4. `RESEND_API_KEY`, `BOOKING_RATE_LIMIT_SECRET`, Turnstile anahtarları ve `CRON_SECRET` server ortamında bulunmalı. Yeni env gerekmiyor; güçlü, rastgele mevcut booking secret kodları HMAC ile korur. Değiştirilirse bekleyen doğrulama kodları geçersiz olur.
5. Kontrollü adresle TR/EN public booking testi yapın: kod gönderme, yanlış kod, süresi dolmuş kod, doğru kod, aynı kodun tekrar kullanımı. Başka kişinin telefonuyla farklı e-posta verildiğinde kayıt eşleşmemeli.
6. Admin/customer randevu oluşturma ve iptali, çalışma saatleri dışında doğrudan INSERT reddi, iki farklı organization ve aynı slot yarış testlerini test projesinde doğrulayın.
7. Randevuyu taşıyın: pending reminder zamanı değişmeli. Önceden gönderilen reminder tekrar gönderilmez. Bildirim işlemdeyken tarih/müşteri değiştirme 409 dönebilir; işlem sonrası tekrar deneyin. İptal/lifecycle işlemleri engellenmez.
8. Cron'u mevcut beş dakikalık takvimle yeniden açın. Worker çağrı başına 5 kayıt alır. Geçici hata sonrası tek retry vardır; 10 dakikayı aşan processing kayıtları sonraki cron'da `non_retryable:worker_interrupted` ile failed kapanır. Sonucu belirsiz gönderimler otomatik tekrar gönderilmez.
9. `notification_finalize_failed`, 503 cevapları ve PostgreSQL `notification_log_insert_failed` uyarıları için operasyonel izleme yapın. Veritabanı kesintisinde anında finalizasyon garanti edilemez; kurtarma için sonraki başarılı cron çağrısı gerekir.
10. Daha önce paylaşılmış gerçek anahtar/şifreleri ilgili sağlayıcılarda yenileyin; bunlar bu kod değişikliğiyle otomatik döndürülmez. Supabase public signup/CAPTCHA ayarlarını ve canlı RLS policy'lerini ayrıca kontrol edin.

Yeni migration'lar tekrar çalıştırılabilir. Güvenlik grant'larını geri açarak rollback yapmayın; bu sürümden önceki uygulamaya tek başına rollback public booking'i bozabilir.

Yerel SQL testleri canlı veritabanına bağlanmadan PGlite ile çalıştırılabilir. PGlite uygulama bağımlılığı değildir:

```powershell
npm.cmd install --prefix "$env:TEMP/artexo-security-pg" --no-audit --no-fund @electric-sql/pglite
node scripts/test-security-migrations.mjs "$env:TEMP/artexo-security-pg/node_modules/@electric-sql/pglite/dist/index.js"
npm.cmd run test:booking
npm.cmd run lint
npm.cmd run build
```

Bu bellek içi testler canlı Supabase'in tüm policy/extension yapılandırmasını veya gerçek paralel bağlantı yarışını doğrulamaz; test projesindeki entegrasyon testlerinin yerine geçmez.

- Destructive SQL veya production reset onerilmez.
- Sorunlu deploy icin once Vercel'de onceki basarili deployment'a rollback yapin.
- Migration uygulanmis ve geri alinmasi gerekiyorsa, once veri etkisini degerlendirin; tablo/kolon silme gibi destructive adimlari dogrudan uygulamayin.
- Cron sorununda cron job gecici olarak disable edilebilir; mevcut job kayitlari silinmemelidir.
