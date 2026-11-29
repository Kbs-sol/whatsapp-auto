import { alertLevel, type AlertLevel } from './limits'

/**
 * Capacity model: how far the Cloudflare free tier stretches for a given tenant profile.
 *
 * The binding constraint is D1 "rows written" (100k/day, hard-enforced since 2026-09-01), NOT
 * Worker requests. D1 bills index maintenance as extra written rows, so each logical insert costs
 * (1 + number of indexes touched). The constants below are ESTIMATES from the *planned* Phase 2 schema
 * Phase 2 re-measured inbound and status paths against the real schema (tests/write-cost.test.ts); outbound and order
 * costs remain estimates until Phase 3/4 build those paths. Re-check against D1Db.rowsWritten once real traffic exists.
 */
export const WRITE_COST = {
  /**
   * MEASURED in Phase 2 (tests/write-cost.test.ts, known contact): inbox insert 7 (row + 2 indexes + PK, then the
   * done-update touches status/processed_at/payload), conversation update 2, message insert 4, usage upsert 2 = 15.
   * Previous Phase 1 estimate was 12 (1.25x under; below the 1.5x ADR revisit trigger).
   */
  inboundMessage: 15,
  /** MEASURED: extra rows when the sender is a first-time contact (contact insert 3 + conversation insert vs update 2) = 22 - 15. */
  newContactExtra: 7,
  /** messages insert (1+2 idx) + conversation last_message update (1+1) + usage (1) */
  outboundMessage: 6,
  /** status webhook handled inline (no inbox row): monotonic UPDATE. MEASURED 1 row (status is not indexed); kept at 2 as a margin until real D1 meters confirm. */
  statusEvent: 2,
  /** order + ~3 items + payment + 4 status events + cart clear, with indexes */
  order: 25,
} as const

export interface TenantProfile {
  tenants: number
  /** customer-initiated conversations per tenant per month */
  conversationsPerTenantMonth: number
  inboundPerConversation: number
  outboundPerConversation: number
  /** webhook status events per outbound message (sent, delivered, read) */
  statusEventsPerOutbound: number
  /** share of conversations that end in an order (0..1) */
  orderRate: number
  /** share of conversations started by a first-time contact (0..1). ASSUMPTION; launch is likely higher, steady state lower. */
  newContactShare: number
  agentsPerTenant: number
  agentHoursPerDay: number
  /** inbox poll interval while an agent tab is visible */
  pollSeconds: number
  /** busiest day vs. average day */
  peakFactor: number
  /** dashboard API calls per agent per hour excluding polling (page loads, saves, etc.) */
  dashboardCallsPerAgentHour: number
}

export const LAUNCH_LOW: TenantProfile = {
  tenants: 10, conversationsPerTenantMonth: 500, inboundPerConversation: 5, outboundPerConversation: 6,
  statusEventsPerOutbound: 3, orderRate: 0.3, newContactShare: 0.5, agentsPerTenant: 2, agentHoursPerDay: 4, pollSeconds: 20,
  peakFactor: 2, dashboardCallsPerAgentHour: 30,
}
export const LAUNCH_HIGH: TenantProfile = { ...LAUNCH_LOW, conversationsPerTenantMonth: 2000 }

export interface Estimate {
  profile: TenantProfile
  conversationsPerDayAvg: number
  conversationsPerDayPeak: number
  rowsWrittenPerConversation: number
  rowsWrittenPerDayPeak: number
  workerRequestsPerDayPeak: number
  d1WritesLevel: AlertLevel
  requestsLevel: AlertLevel
  d1WritesPct: number
  requestsPct: number
  /** conversations/day platform-wide at which D1 writes hit 100% (no peak factor) */
  d1WriteCeilingConvPerDay: number
}

export function rowsWrittenPerConversation(p: TenantProfile): number {
  return (
    p.inboundPerConversation * WRITE_COST.inboundMessage +
    p.outboundPerConversation * (WRITE_COST.outboundMessage + p.statusEventsPerOutbound * WRITE_COST.statusEvent) +
    p.orderRate * WRITE_COST.order +
    p.newContactShare * WRITE_COST.newContactExtra
  )
}

export function estimate(p: TenantProfile, d1WriteLimit = 100_000, requestLimit = 100_000): Estimate {
  const convDayAvg = (p.tenants * p.conversationsPerTenantMonth) / 30
  const convDayPeak = convDayAvg * p.peakFactor
  const perConv = rowsWrittenPerConversation(p)
  const writesPeak = convDayPeak * perConv

  // Each inbound webhook + each status webhook + each outbound send (our own API call out is a subrequest,
  // not a request) hits a Worker. Static assets are free/unbilled and excluded.
  const webhooksPerConv = p.inboundPerConversation + p.outboundPerConversation * p.statusEventsPerOutbound
  const agents = p.tenants * p.agentsPerTenant
  const pollsPerDay = agents * p.agentHoursPerDay * (3600 / p.pollSeconds)
  const dashboardPerDay = agents * p.agentHoursPerDay * p.dashboardCallsPerAgentHour
  // Agent replies are API calls too (one per outbound message that is human-sent; assume 50%).
  const replyCalls = convDayPeak * p.outboundPerConversation * 0.5
  const reqPeak = convDayPeak * webhooksPerConv + pollsPerDay + dashboardPerDay + replyCalls

  return {
    profile: p,
    conversationsPerDayAvg: convDayAvg,
    conversationsPerDayPeak: convDayPeak,
    rowsWrittenPerConversation: perConv,
    rowsWrittenPerDayPeak: writesPeak,
    workerRequestsPerDayPeak: reqPeak,
    d1WritesPct: writesPeak / d1WriteLimit,
    requestsPct: reqPeak / requestLimit,
    d1WritesLevel: alertLevel(writesPeak, d1WriteLimit),
    requestsLevel: alertLevel(reqPeak, requestLimit),
    d1WriteCeilingConvPerDay: d1WriteLimit / perConv,
  }
}

/**
 * Storage model. ASSUMPTIONS (not measured): ~1,000 bytes per message row including its indexes,
 * ~11 messages per conversation (5 in + 6 out), and nothing else material. Raw webhook payloads are
 * purged after 7 days and are therefore excluded from steady-state growth.
 */
export const STORAGE_ASSUMPTIONS = {
  bytesPerMessageRow: 1_000,
  messagesPerConversation: 11,
  /** D1 Free: max size of ONE database (account total is 5 GB, but each DB is capped at 500 MB). */
  freeDbCapBytes: 500_000_000,
  /** D1 Workers Paid: max size of one database. */
  paidDbCapBytes: 10_000_000_000,
} as const

export function storageGrowthBytesPerMonth(p: TenantProfile): number {
  const a = STORAGE_ASSUMPTIONS
  return p.tenants * p.conversationsPerTenantMonth * a.messagesPerConversation * a.bytesPerMessageRow
}

/** Months until the free 500 MB database is full, with no archival. */
export function monthsUntilFreeDbFull(p: TenantProfile): number {
  return STORAGE_ASSUMPTIONS.freeDbCapBytes / storageGrowthBytesPerMonth(p)
}

/** Steady-state DB size if messages older than `retentionDays` are archived to R2. */
export function steadyStateBytes(p: TenantProfile, retentionDays: number): number {
  return storageGrowthBytesPerMonth(p) * (retentionDays / 30)
}
