/**
 * Tenant resolution middleware: decides which tenant this request runs as.
 *
 * Source of truth: the `X-Tenant-ID` header (tenant slug or UUID). The header
 * is only a *claim*; it is trusted only after confirming that the
 * authenticated user has a Membership in that tenant. One query loads the
 * membership, the tenant, its plan and the plan's enabled features.
 *
 * On success it attaches:
 *   req.tenant     { id, name, slug, status, plan }
 *   req.membership { id, role }
 *   req.features   Set<string> of feature keys enabled on the tenant's plan
 *   req.db         tenant-scoped Prisma client (see lib/tenantPrisma.js)
 *
 * Tenant switching on the frontend is just sending a different header value;
 * the same token works for every tenant the user belongs to.
 */
const prisma = require('../lib/prisma');
const { forTenant } = require('../lib/tenantPrisma');
const AppError = require('../utils/AppError');

const TENANT_HEADER = 'x-tenant-id';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function resolveTenant(req, _res, next) {
  const raw = (req.get(TENANT_HEADER) || '').trim().toLowerCase();
  if (!raw) throw AppError.badRequest('Missing X-Tenant-ID header');
  if (!UUID_RE.test(raw) && !SLUG_RE.test(raw)) throw AppError.badRequest('Malformed X-Tenant-ID header');

  // Super Admins operate the platform; they are not tenant members and get no
  // implicit access to tenant data (least privilege).
  if (req.user.isSuperAdmin) {
    throw AppError.forbidden('Super Admins cannot access tenant-scoped data', 'SUPER_ADMIN_NO_TENANT_ACCESS');
  }

  const membership = await prisma.membership.findFirst({
    where: {
      userId: req.user.id,
      tenant: UUID_RE.test(raw) ? { id: raw } : { slug: raw },
    },
    select: {
      id: true,
      role: true,
      tenant: {
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          plan: {
            select: {
              id: true,
              key: true,
              name: true,
              maxMembers: true,
              features: { select: { feature: { select: { key: true } } } },
            },
          },
        },
      },
    },
  });

  // Same response whether the tenant doesn't exist or the user isn't a member,
  // so the API can't be used to discover other tenants' slugs.
  if (!membership) throw AppError.notFound('Tenant not found or you are not a member');

  const { tenant } = membership;
  if (tenant.status !== 'ACTIVE') {
    throw AppError.forbidden('This tenant account is suspended', 'TENANT_SUSPENDED');
  }

  const { features, ...plan } = tenant.plan;
  req.tenant = { id: tenant.id, name: tenant.name, slug: tenant.slug, status: tenant.status, plan };
  req.membership = { id: membership.id, role: membership.role };
  req.features = new Set(features.map((pf) => pf.feature.key));
  req.db = forTenant(tenant.id);
  next();
}

module.exports = resolveTenant;
