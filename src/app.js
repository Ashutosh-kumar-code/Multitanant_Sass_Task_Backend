/**
 * Express application (no network listener here, so tests can import it).
 *
 * Middleware pipeline per route group:
 *
 *   /api/v1/auth/*        public (login) / authenticate (me)
 *   /api/v1/admin/*       authenticate -> requireSuperAdmin
 *   /api/v1/tenant/*      authenticate -> resolveTenant
 *   /api/v1/<module>/*    authenticate -> resolveTenant -> requireFeature(<module>)
 */
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const swaggerUi = require('swagger-ui-express');

const env = require('./config/env');
const prisma = require('./lib/prisma');
const { FEATURES } = require('./config/features');
const authenticate = require('./middleware/authenticate');
const resolveTenant = require('./middleware/resolveTenant');
const requireFeature = require('./middleware/requireFeature');
const { requireSuperAdmin } = require('./middleware/rbac');
const { errorHandler, notFound } = require('./middleware/errorHandler');
const openapi = require('./docs/openapi');

const authRoutes = require('./modules/auth/auth.routes');
const adminPlanRoutes = require('./modules/admin/plans.routes');
const adminTenantRoutes = require('./modules/admin/tenants.routes');
const tenantRoutes = require('./modules/tenant/tenant.routes');
const projectRoutes = require('./modules/projects/projects.routes');
const taskRoutes = require('./modules/tasks/tasks.routes');
const reportRoutes = require('./modules/reports/reports.routes');
const auditLogRoutes = require('./modules/auditLogs/auditLogs.routes');

const app = express();

app.set('trust proxy', 1); // behind Render/Railway proxy: real client IP for rate limiting
app.disable('x-powered-by');

app.use(helmet());
app.use(
  cors({
    origin(origin, cb) {
      // Allow non-browser clients (curl, Postman) which send no Origin header.
      if (!origin || env.corsOrigins.includes('*') || env.corsOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-ID'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    maxAge: 600,
  }),
);
app.use(express.json({ limit: '100kb' }));
if (env.NODE_ENV !== 'test') app.use(morgan(env.isProd ? 'combined' : 'dev'));

// ── Infra endpoints ─────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.json({ name: 'SaaS Core API', docs: '/docs', health: '/health' }));

app.get('/health', async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ status: 'ok', db: 'up', uptime: Math.round(process.uptime()) });
});

app.get('/docs/openapi.json', (_req, res) => res.json(openapi));
// Swagger UI ships inline scripts, so relax helmet's CSP for the docs page only.
app.use(
  '/docs',
  helmet({ contentSecurityPolicy: false }),
  swaggerUi.serve,
  swaggerUi.setup(openapi, { customSiteTitle: 'SaaS Core API Docs', swaggerOptions: { persistAuthorization: true } }),
);

// ── API v1 ──────────────────────────────────────────────────────────────────
const api = express.Router();
const tenantScoped = [authenticate, resolveTenant];

api.use('/auth', authRoutes);

api.use('/admin', authenticate, requireSuperAdmin, adminPlanRoutes, adminTenantRoutes);

api.use('/tenant', ...tenantScoped, tenantRoutes);
api.use('/projects', ...tenantScoped, requireFeature(FEATURES.PROJECTS), projectRoutes);
api.use('/tasks', ...tenantScoped, requireFeature(FEATURES.TASKS), taskRoutes);
api.use('/reports', ...tenantScoped, requireFeature(FEATURES.REPORTS), reportRoutes);
api.use('/audit-logs', ...tenantScoped, requireFeature(FEATURES.AUDIT_LOGS), auditLogRoutes);

app.use('/api/v1', api);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
