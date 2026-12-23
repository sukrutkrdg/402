export interface PendingPayment {
  hash: string;
  service: string;
  address: string;
  label: string;
  price: string;
  /** personal_sign of onchainRedeemMessage(hash) by the paying wallet. */
  sig?: string;
}

export const PENDING_PAYMENT_KEY = "bazaar_pending_payment";

export function parsePendingPayment(raw: string | null): PendingPayment | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingPayment> | null;
    if (!value || typeof value !== "object") return null;
    if (typeof value.hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value.hash)) return null;
    if (typeof value.service !== "string" || !value.service) return null;
    if (typeof value.address !== "string" || !value.address) return null;
    if (typeof value.label !== "string" || !value.label) return null;
    if (typeof value.price !== "string" || !value.price) return null;
    return {
      hash: value.hash,
      service: value.service,
      address: value.address,
      label: value.label,
      price: value.price,
      ...(typeof value.sig === "string" && /^0x[0-9a-fA-F]+$/.test(value.sig) ? { sig: value.sig } : {}),
    };
  } catch {
    return null;
  }
}