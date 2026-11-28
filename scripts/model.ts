import { estimate, LAUNCH_HIGH, LAUNCH_LOW } from '../src/lib/capacity'
import { metaMonthlyCostInr, SCENARIOS } from '../src/lib/metacost'
import { monthsUntilFreeDbFull, steadyStateBytes, storageGrowthBytesPerMonth } from '../src/lib/capacity'
import { BASE_WEIGHTS, CRITERIA, rank, sensitivity } from './stackscore'

const pct = (n: number) => `${(n * 100).toFixed(0)}%`
console.log('## Capacity (Cloudflare Free), 10 tenants, peak day = 2x average\n')
console.log('| Profile | conv/tenant/mo | rows written/conv | D1 writes/day (peak) | % of 100k | Worker req/day (peak) | % of 100k |')
console.log('|---|---|---|---|---|---|---|')
for (const [name, p] of [['low', LAUNCH_LOW], ['high', LAUNCH_HIGH]] as const) {
  const e = estimate(p)
  console.log(`| ${name} | ${p.conversationsPerTenantMonth} | ${e.rowsWrittenPerConversation.toFixed(0)} | ${e.rowsWrittenPerDayPeak.toFixed(0)} | ${pct(e.d1WritesPct)} (${e.d1WritesLevel}) | ${e.workerRequestsPerDayPeak.toFixed(0)} | ${pct(e.requestsPct)} (${e.requestsLevel}) |`)
}
const e = estimate(LAUNCH_LOW)
console.log(`\nD1 write ceiling: ${e.d1WriteCeilingConvPerDay.toFixed(0)} conversations/day platform-wide (~${(e.d1WriteCeilingConvPerDay * 30).toFixed(0)}/month) before the free tier rejects writes.\n`)
console.log('## Meta cost per tenant per month (INR, Oct-2026 rate card, India recipients)\n')
console.log('| Scenario | service billed | service | utility | marketing | subtotal | GST 18% | total |')
console.log('|---|---|---|---|---|---|---|---|')
for (const [name, s] of Object.entries(SCENARIOS)) {
  const c = metaMonthlyCostInr(s)
  console.log(`| ${name} | ${c.serviceMessagesBilled} | ${c.serviceInr} | ${c.utilityInr} | ${c.marketingInr} | ${c.subtotalInr} | ${c.gstInr} | ${c.totalInr} |`)
}

console.log('\n## Storage (D1 Free caps ONE database at 500 MB)\n')
console.log('| Profile | growth MB/month | months until 500 MB full (no archival) | steady-state MB with 90-day retention |')
console.log('|---|---|---|---|')
for (const [name, p] of [['low', LAUNCH_LOW], ['high', LAUNCH_HIGH]] as const) {
  console.log(`| ${name} | ${(storageGrowthBytesPerMonth(p) / 1e6).toFixed(0)} | ${monthsUntilFreeDbFull(p).toFixed(1)} | ${(steadyStateBytes(p, 90) / 1e6).toFixed(0)} |`)
}
console.log('\n## Stack ranking (weights: ' + CRITERIA.map((c) => `${c.label} ${BASE_WEIGHTS[c.key]}`).join(', ') + ')\n')
console.log('| Rank | Stack | Score /5 | Eligible at $0 for commercial use |')
console.log('|---|---|---|---|')
rank().forEach((r, i) => console.log(`| ${i + 1} | ${r.c.name} | ${r.score.toFixed(2)} | ${r.eligible ? 'yes' : 'NO: ' + r.c.gate} |`))
console.log('\n## Sensitivity (double one weight at a time)\n')
console.log('| Doubled | Winner | Margin over #2 |')
console.log('|---|---|---|')
for (const s of sensitivity()) console.log(`| ${s.doubled} | ${s.winner} | ${s.margin.toFixed(2)} |`)
