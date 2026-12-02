export function verificationMessages(locale?: string) {
  return locale === "en" ? {
    send: "Send verification code", sending: "Sending code...", resend: "Send a new code", code: "Email verification code",
    sent: "A 6-digit code has been sent to your email. It is valid for 10 minutes.",
    invalid: "The code is invalid, expired or already used. Check it or request a new code.",
    unavailable: "The verification email could not be sent. Please try again later.",
    required: "Verify your email with the code before creating your appointment.",
    subject: "Artexo booking verification", body: "Your booking verification code",
  } : {
    send: "Doğrulama kodu gönder", sending: "Kod gönderiliyor...", resend: "Yeni kod gönder", code: "E-posta doğrulama kodu",
    sent: "E-posta adresinize 6 haneli kod gönderildi. Kod 10 dakika geçerlidir.",
    invalid: "Kod geçersiz, süresi dolmuş veya kullanılmış. Kontrol edin ya da yeni kod isteyin.",
    unavailable: "Doğrulama e-postası gönderilemedi. Lütfen daha sonra tekrar deneyin.",
    required: "Randevu oluşturmadan önce gönderilen kodla e-postanızı doğrulayın.",
    subject: "Artexo randevu doğrulama", body: "Randevu doğrulama kodunuz",
  };
}
