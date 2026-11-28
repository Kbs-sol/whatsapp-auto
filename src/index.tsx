import { Hono } from 'hono'
import { renderer } from './renderer'

export type Bindings = {
  // Phase 2 adds: DB (D1), FILES (R2), and secrets (see docs/manual-steps.md)
}

const app = new Hono<{ Bindings: Bindings }>()

app.use(renderer)

/** Liveness probe. Intentionally touches no storage so uptime checks cost no D1 rows. */
app.get('/api/health', (c) =>
  c.json({ ok: true, service: 'whatsapp-auto', phase: 1, time: new Date().toISOString() }),
)

app.get('/', (c) =>
  c.render(
    <main>
      <h1>WhatsApp Business Automation</h1>
      <p>
        Multi-tenant WhatsApp ordering and automation for small businesses. This deployment is the
        Phase 1 architecture baseline: no tenant features are live yet.
      </p>
      <p>
        Status: <strong>architecture decided, backend in progress</strong>. See the repository
        documentation under <code>docs/</code>.
      </p>
    </main>,
  ),
)

export default app
