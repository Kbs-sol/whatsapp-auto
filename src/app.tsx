import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { d1For, apiBurstLimit, baseMiddleware, loadSession, meter, originCheck } from './middleware'
import { HttpError, type AppEnv, type Bindings } from './env'
import type { Db } from './ports/db'
import { log, errFields } from './lib/log'
import { renderer } from './renderer'
import { adminRoutes } from './routes/admin'
import { authRoutes } from './routes/auth'
import { tenantRoutes } from './routes/tenant'
import { webhookRoutes } from './routes/webhooks'

export const PHASE = 2

/** App factory. `makeDb` is the seam tests use to run the same app on SQLite or Postgres. */
export function createApp(makeDb: (env: Bindings) => Db = d1For) {
  const app = new Hono<AppEnv>()

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status as ContentfulStatusCode)
    }
    log('error', 'unhandled', { path: c.req.path, method: c.req.method, requestId: c.get('requestId'), ...errFields(err) })
    return c.json({ error: { code: 'internal', message: 'Something went wrong', requestId: c.get('requestId') } }, 500)
  })
  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: { code: 'not_found', message: 'Not found' } }, 404) : c.text('Not found', 404)))

  app.use('*', baseMiddleware(makeDb))

  /** Liveness probe. Touches no storage so uptime checks cost no D1 rows. */
  app.get('/api/health', (c) => c.json({ ok: true, service: 'whatsapp-auto', phase: PHASE, time: new Date().toISOString() }))

  app.use('/api/*', meter, apiBurstLimit(), originCheck)
  app.route('/api/webhooks', webhookRoutes)
  app.use('/api/*', loadSession)
  app.route('/api/auth', authRoutes)
  app.route('/api/tenants', tenantRoutes)
  app.route('/api/admin', adminRoutes)

  app.use('/', renderer)
  app.get('/', (c) =>
    c.render(
      <main>
        <h1>WhatsApp Business Automation</h1>
        <p>Multi-tenant WhatsApp ordering and automation for small businesses.</p>
        <p>
          Status: <strong>core backend (Phase 2)</strong>. Authentication, tenant isolation and the WhatsApp webhook are live;
          dashboards arrive in Phase 4. See the repository documentation under <code>docs/</code>.
        </p>
      </main>,
    ),
  )
  return app
}
