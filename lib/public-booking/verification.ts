import { createHmac } from "node:crypto";

export function bookingVerificationHash(secret: string, purpose: string, value: string) {
  return createHmac("sha256", secret).update(`booking-verification:${purpose}:${value}`).digest("hex");
}

export function bookingContactHash(secret: string, email: string, phone: string) {
  return bookingVerificationHash(secret, "contact", JSON.stringify([email.trim().toLowerCase(), phone]));
}
