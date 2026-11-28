/**
 * Meta (WhatsApp Business Platform) per-message cost model for India (INR).
 *
 * SOURCE OF TRUTH: Meta's official rate card workbook "Cost per message in INR ... effective
 * October 1, 2026" linked from
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
 * (page updated 2026-11-18). Row "India": Marketing 0.8631, Utility 0.115, Authentication 0.115,
 * Authentication-International 2.4971, Service 0.115. Verified 2026-11-28.
 *
 * NOTE ON CONFLICTING SOURCES: whatsappbusiness.com/products/platform-pricing and many blog posts still
 * say service + in-window utility messages are free. Meta's developer docs say both became chargeable
 * again on 2026-10-01 (service: first 1,000 per business phone number per month free). We follow the
 * developer docs + rate card, which is the conservative (higher-cost) reading.
 *
 * Meta charges only for DELIVERED business->user messages; user->business messages are free.
 * Prices exclude GST. Meta may change rates only on Jan/Apr/Jul/Oct 1 (1 month notice).
 */
export const META_INR_RATES = {
  effective: '2026-10-01',
  marketing: 0.8631,
  utility: 0.115,
  authentication: 0.115,
  service: 0.115,
  freeServiceMessagesPerPhoneNumberPerMonth: 1000,
} as const

export interface TenantMessagingProfile {
  conversationsPerMonth: number
  /** non-template replies the business sends inside the 24h window (bot + agent) */
  serviceMessagesPerConversation: number
  /** number of orders per month; each triggers utility templates (confirmation, status updates) */
  ordersPerMonth: number
  utilityTemplatesPerOrder: number
  marketingTemplatesPerMonth: number
  /** share of conversations that start from a click-to-WhatsApp ad (free entry point window: all categories free except Meta Business Agent) */
  freeEntryPointShare: number
  /** business phone numbers (each gets its own 1,000 free service messages) */
  phoneNumbers: number
}

export interface MetaCostBreakdown {
  serviceMessagesBilled: number
  serviceInr: number
  utilityInr: number
  marketingInr: number
  subtotalInr: number
  gstInr: number
  totalInr: number
}

export function metaMonthlyCostInr(p: TenantMessagingProfile, gstRate = 0.18): MetaCostBreakdown {
  const chargeable = 1 - p.freeEntryPointShare
  const serviceTotal = p.conversationsPerMonth * p.serviceMessagesPerConversation * chargeable
  const freeTier = META_INR_RATES.freeServiceMessagesPerPhoneNumberPerMonth * p.phoneNumbers
  const serviceBilled = Math.max(0, serviceTotal - freeTier)
  const serviceInr = serviceBilled * META_INR_RATES.service
  const utilityInr = p.ordersPerMonth * p.utilityTemplatesPerOrder * META_INR_RATES.utility * chargeable
  const marketingInr = p.marketingTemplatesPerMonth * META_INR_RATES.marketing
  const subtotal = serviceInr + utilityInr + marketingInr
  const gst = subtotal * gstRate
  return {
    serviceMessagesBilled: Math.round(serviceBilled),
    serviceInr: round2(serviceInr),
    utilityInr: round2(utilityInr),
    marketingInr: round2(marketingInr),
    subtotalInr: round2(subtotal),
    gstInr: round2(gst),
    totalInr: round2(subtotal + gst),
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100

export const SCENARIOS: Record<string, TenantMessagingProfile> = {
  small: { conversationsPerMonth: 500, serviceMessagesPerConversation: 6, ordersPerMonth: 150, utilityTemplatesPerOrder: 2, marketingTemplatesPerMonth: 0, freeEntryPointShare: 0, phoneNumbers: 1 },
  large: { conversationsPerMonth: 2000, serviceMessagesPerConversation: 6, ordersPerMonth: 600, utilityTemplatesPerOrder: 2, marketingTemplatesPerMonth: 0, freeEntryPointShare: 0, phoneNumbers: 1 },
  largeWithBroadcast: { conversationsPerMonth: 2000, serviceMessagesPerConversation: 6, ordersPerMonth: 600, utilityTemplatesPerOrder: 2, marketingTemplatesPerMonth: 1000, freeEntryPointShare: 0, phoneNumbers: 1 },
  largeFromAds: { conversationsPerMonth: 2000, serviceMessagesPerConversation: 6, ordersPerMonth: 600, utilityTemplatesPerOrder: 2, marketingTemplatesPerMonth: 0, freeEntryPointShare: 0.6, phoneNumbers: 1 },
}
