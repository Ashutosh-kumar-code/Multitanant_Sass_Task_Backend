# SaaS Core API: Multi-Tenant Backend

Node.js + Express 5 + PostgreSQL (Prisma) backend for a multi-tenant SaaS:

- **Strict tenant isolation.** A tenant-scoped data-access layer is backed by composite foreign keys in the database.
- **Plan-based feature gating.** The Super Admin toggles modules per plan at runtime, and the change applies on the next request.
- **JWT authentication** with two-axis RBAC: the platform role (Super Admin) and a per-tenant role (Tenant Admin / Tenant User).
- **Zod validation**, centralized error handling, OpenAPI docs and integration tests.

| | |
|---|---|
| Live API | https://multitanant-sass-task-backend.onrender.com |
| Swagger docs | https://multitanant-sass-task-backend.onrender.com/docs |
| Live frontend | https://multitanant-sass-task-frontend-three.vercel.app |
| Frontend repo | https://github.com/Ashutosh-kumar-code/Multitanant_Sass_Task_Frontend |

---

## 1. Architecture

```
Client ──► helmet / CORS / JSON limit
        ──► /api/v1/auth          login (rate-limited), me
        ──► /api/v1/admin/*       authenticate ─► requireSuperAdmin
        ──► /api/v1/tenant/*      authenticate ─► resolveTenant
        ──► /api/v1/projects|tasks|reports|audit-logs
                                  authenticate ─► resolveTenant ─► requireFeature(key) ─► [requireTenantRole]
        ──► errorHandler (one JSON error shape for everything)
```

```
src/
├── app.js                  # middleware pipeline + route mounting
├── server.js               # listener + graceful shutdown
├── config/                 # env validation (zod), feature catalogue
├── lib/
│   ├── prisma.js           # raw client (platform-level code only)
│   └── tenantPrisma.js     # ★ tenant-scoped client: auto-injects tenantId
├── middleware/
│   ├── authenticate.js     # JWT verify + load user
│   ├── resolveTenant.js    # ★ X-Tenant-ID → membership check → req.tenant/req.db
│   ├── requireFeature.js   # ★ plan feature gate
│   ├── rbac.js             # requireSuperAdmin, requireTenantRole
│   ├── validate.js         # zod → req.valid
│   └── errorHandler.js     # AppError / Zod / Prisma → JSON
├── modules/                # one router per domain
│   ├── auth/  admin/  tenant/  projects/  tasks/  reports/  auditLogs/
└── docs/openapi.yaml       # served at /docs
```

## 2. Database schema

```mermaid
erDiagram
  User ||--o{ Membership : has
  Tenant ||--o{ Membership : has
  Plan ||--o{ Tenant : "subscribed by"
  Plan ||--o{ PlanFeature : enables
  Feature ||--o{ PlanFeature : "enabled in"
  Tenant ||--o{ Project : owns
  Tenant ||--o{ Task : owns
  Project ||--o{ Task : "contains (composite FK)"
  Tenant ||--o{ AuditLog : owns
  User ||--o{ Task : "assigned / created"

  User { uuid id PK; string email UK; string passwordHash; bool isSuperAdmin; bool isActive }
  Plan { uuid id PK; string key UK; string name; int priceCents; int maxMembers; bool isActive }
  Feature { uuid id PK; string key UK; string name }
  PlanFeature { uuid planId PK,FK; uuid featureId PK,FK }
  Tenant { uuid id PK; string slug UK; string name; enum status; uuid planId FK }
  Membership { uuid id PK; uuid userId FK; uuid tenantId FK; enum role }
  Project { uuid id PK; uuid tenantId FK; string name; enum status }
  Task { uuid id PK; uuid tenantId FK; uuid projectId FK; enum status; uuid assigneeId FK }
  AuditLog { uuid id PK; uuid tenantId FK; uuid actorId FK; string action; json metadata }
```

**Design choices**

| Decision | Why |
|---|---|
| **Shared DB, shared schema, `tenantId` column** | Simplest to operate, cheap per tenant, and one migration covers everyone. Isolation is enforced in the data-access layer and backed by DB constraints. Schema-per-tenant or DB-per-tenant can be added later for very large customers. |
| **`User` is global, `Membership` holds the role** | The same person can be an admin in one tenant and a user in another (see `consultant@demo.com`). Avoids duplicate accounts. |
| **`PlanFeature` join table where a row means "enabled"** | Normalized many-to-many. A toggle is an insert or delete, and there are no redundant `false` rows. Adding a plan or feature needs no schema change. |
| **Composite FK `Task(projectId, tenantId) → Project(id, tenantId)`** | The database itself rejects a task pointing at another tenant's project, even if application code is bypassed. |
| **`@@unique([tenantId, name])` on Project** | Names are unique *per tenant*, not globally (two tenants can both have "Website"). |
| **Indexes lead with `tenantId`** | Every tenant query filters by `tenantId` first: `(tenantId, createdAt)`, `(tenantId, status)`, `(tenantId, projectId)`, `(tenantId, assigneeId)`, `audit_logs(tenantId, createdAt DESC)`. |
| **`onDelete`** | Tenant delete cascades to its data. Plan delete is `Restrict`ed while tenants use it. Deleting a user sets `createdBy`/`assignee` to null, so history is kept. |
| **UUID primary keys** | Not enumerable (`/projects/1`, `/projects/2` …), and safe to expose. |

Full schema: [`prisma/schema.prisma`](prisma/schema.prisma). Migrations are in `prisma/migrations/`.

## 3. Tenant isolation (how and why)

1. **Resolution** ([`resolveTenant.js`](src/middleware/resolveTenant.js)). The client sends `X-Tenant-ID: <slug|uuid>`. The header is only a claim. One query loads the caller's **Membership** for that tenant, along with the tenant, plan and enabled features.
   - Not a member, or no such tenant → **404**, with the same body in both cases, so tenant slugs can't be enumerated.
   - Tenant `SUSPENDED` → **403 `TENANT_SUSPENDED`**.
   - Super Admin → **403**. Platform operators get no implicit access to customer data (least privilege).
2. **Query scoping** ([`tenantPrisma.js`](src/lib/tenantPrisma.js)). `req.db = forTenant(tenantId)` is a Prisma client extension that, for every tenant-owned model:
   - adds `where.tenantId` to every read, update, delete, count and groupBy (including `findUnique`, `update` and `delete` by id);
   - forces `data.tenantId` on every create, overriding anything the client sent;
   - strips `tenantId` from update payloads, so a row can't be moved across tenants.

   Controllers never write `tenantId` at all. A forgotten filter in a handler cannot leak data, and another tenant's id simply behaves as **404 Not Found**.
3. **Database constraints** form the last line of defense: composite FKs, plus per-tenant unique keys.
4. **Validation strips unknown fields.** Handlers read only `req.valid.*`, so a smuggled `tenantId` or `role` never reaches Prisma.

All of this is covered by tests in [`tests/api.test.js`](tests/api.test.js): cross-tenant read, update and delete by id, cross-tenant FK, smuggled `tenantId`, list leakage, and a DB-level bypass attempt.

## 4. Subscription plans and feature gating

- `Feature` = a module in code (`projects`, `tasks`, `reports`, `audit_logs`). `Plan` ↔ `Feature` is data.
- The Super Admin toggles with `PUT /admin/plans/:id/features/:key { enabled }` (idempotent) or replaces the whole set with `PUT /admin/plans/:id/features`.
- **Backend enforcement:** `requireFeature('tasks')` is mounted on the whole `/tasks` router and returns `403 FEATURE_NOT_IN_PLAN`.
- **Frontend:** `GET /tenant/context` returns every feature with an `enabled` flag, and the UI locks the modules that are disabled.
- **No stale permissions:** the JWT contains only the user id. Features and role are read from the DB on each request, so a toggle, plan change, role change or suspension applies on the very next request. The cost is one indexed query per request; see the scaling notes for caching.
- **Plan limits:** `Plan.maxMembers` is enforced when adding members (`403 PLAN_LIMIT_REACHED`).

## 5. Authentication and RBAC

- `POST /auth/login` → HS256 JWT (`sub`, `iss`, `aud`, `exp`). The algorithm is pinned on verify. Passwords are hashed with bcrypt (cost 10). Login is rate-limited (20 requests per 15 minutes per IP), and a dummy hash comparison stops timing attacks from revealing which emails exist.
- Each request re-loads the user, so deactivated accounts are locked out immediately.

| Action | Super Admin | Tenant Admin | Tenant User |
|---|:-:|:-:|:-:|
| Manage plans, features and tenants (`/admin/*`) | ✅ | ❌ | ❌ |
| Read tenant data | ❌ | ✅ | ✅ |
| Create and update projects | ❌ | ✅ | ✅ |
| Delete projects and tasks | ❌ | ✅ | ❌ |
| Update a task | ❌ | any task | only tasks they created or are assigned to |
| Manage members and roles | ❌ | ✅ | ❌ (view only) |
| View audit logs | ❌ | ✅ (if in plan) | ❌ |

Guard rails: a tenant can't lose its last admin (by demotion or removal). An assignee must be a member of the same tenant. Tasks can't be added to archived projects.

## 6. API overview

Base: `/api/v1`. Interactive docs: **`/docs`** (Swagger UI); raw spec: `/docs/openapi.json`.

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | public, rate-limited |
| GET | `/auth/me` | user + memberships |
| GET | `/admin/features` | Super Admin |
| GET/POST | `/admin/plans` | Super Admin |
| GET/PATCH/DELETE | `/admin/plans/:id` | |
| PUT | `/admin/plans/:id/features` | replace feature set |
| PUT | `/admin/plans/:id/features/:featureKey` | toggle one |
| GET/POST | `/admin/tenants` | create = tenant + first admin, in one transaction |
| GET/PATCH | `/admin/tenants/:id` | change plan, suspend |
| GET | `/tenant/context` | tenant + role + plan + features |
| GET/POST | `/tenant/members` | |
| PATCH/DELETE | `/tenant/members/:id` | |
| GET/POST | `/projects` | feature `projects` |
| GET/PATCH/DELETE | `/projects/:id` | |
| GET/POST | `/tasks` | feature `tasks` |
| GET/PATCH/DELETE | `/tasks/:id` | |
| GET | `/reports/summary` | feature `reports` |
| GET | `/audit-logs` | feature `audit_logs`, admin |

Every error has the same shape:

```json
{ "error": { "code": "FEATURE_NOT_IN_PLAN", "message": "The \"tasks\" module is not included in your Starter plan", "details": { "feature": "tasks", "plan": "starter" } } }
```

Status codes: 400 bad input or header · 401 auth · 403 role, feature, limit or suspension · 404 (including other tenants' ids) · 409 unique conflict · 422 validation · 429 rate limit · 500 (no internals leaked in production).

## 7. Test credentials

Password for **all** accounts: `Password@123`

| Role | Email | Tenant / plan |
|---|---|---|
| Super Admin | `superadmin@saascore.dev` | platform |
| Tenant Admin | `admin@acme.com` | Acme Corp: **Starter** (projects; max 3 members) |
| Tenant User | `user@acme.com` | Acme Corp: Starter |
| Tenant Admin | `admin@globex.com` | Globex Inc: **Pro** (projects, tasks, reports) |
| Tenant User | `user@globex.com` | Globex Inc: Pro |
| Tenant Admin | `admin@initech.com` | Initech: **Enterprise** (everything incl. audit logs) |
| Multi-tenant | `consultant@demo.com` | User in Acme, **Admin** in Globex, User in Initech (for tenant switching) |

## 8. Local setup

Prerequisites: Node 20+, and PostgreSQL 14+ (or Docker).

```bash
# 1. Database (Docker example)
docker run -d --name saas-pg -e POSTGRES_USER=saas -e POSTGRES_PASSWORD=saas \
  -e POSTGRES_DB=saas_core -p 5433:5432 postgres:16-alpine

# 2. Install and configure
npm install
cp .env.example .env          # set DATABASE_URL and a JWT_SECRET of 32+ characters

# 3. Migrate and seed
npm run db:deploy             # or `npm run db:migrate` while developing the schema
npm run db:seed

# 4. Run
npm run dev                   # http://localhost:4000, docs at /docs

# 5. Tests (integration tests against the seeded DB)
npm run db:reset && npm test
```

| Script | Purpose |
|---|---|
| `dev` / `start` | run with watch mode / plain |
| `start:prod` | `migrate deploy` + idempotent seed + start (used on Render) |
| `db:migrate` / `db:deploy` / `db:seed` / `db:reset` | Prisma workflow |
| `test` | node:test + supertest integration suite (28 tests) |

## 9. Deployment (Render)

1. Push this repo to GitHub.
2. Render → **New → Blueprint** → pick the repo. [`render.yaml`](render.yaml) creates the web service plus a Postgres database and generates `JWT_SECRET`.
3. Set `CORS_ORIGINS` to the Vercel frontend URL (comma-separate several).
4. The first boot runs the migrations and the seed. Check `/health`.

## 10. Production scaling and next steps

- **Per-request context cost:** the membership, plan and features query can be cached in Redis (key `tenant-ctx:{userId}:{tenantId}`, short TTL, invalidated on plan, role or status changes) to remove one DB round-trip.
- **Defense in depth:** add PostgreSQL **Row-Level Security** (`SET app.tenant_id` per transaction with a `tenant_id = current_setting(...)` policy), so even raw SQL is isolated.
- **Noisy neighbours / big tenants:** hash-partition large tables by `tenant_id`, or move enterprise tenants to dedicated schemas or databases, routed by the same `resolveTenant` step.
- **Auth:** short-lived access tokens plus rotating refresh tokens (httpOnly cookie), a `tokenVersion` for "log out everywhere", invite-by-email instead of an admin setting the password.
- **Ops:** connection pooling (PgBouncer / Prisma Accelerate), structured logs with request ids, rate limits per tenant, and migrations as a separate release step.
- **Audit:** write the audit log in the same transaction as every mutation (already done for member changes), or use an outbox pattern.
