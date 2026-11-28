/**
 * Super Admin: tenant (organization) management.
 * Super Admins can create tenants, assign/change plans and suspend tenants,
 * but they never see tenant business data (projects, tasks, logs).
 */
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const prisma = require('../../lib/prisma');
const validate = require('../../middleware/validate');
const AppError = require('../../utils/AppError');
const { paginationQuery, toSkipTake, pageMeta } = require('../../utils/pagination');
const { z, idParams, uuid, email, password, slug } = require('../../utils/schemas');

const router = Router();

const tenantSelect = {
  id: true, name: true, slug: true, status: true, createdAt: true, updatedAt: true,
  plan: { select: { id: true, key: true, name: true } },
  _count: { select: { memberships: true } },
};

const toTenantDto = ({ _count, ...t }) => ({ ...t, memberCount: _count.memberships });

const listQuery = z.object({
  ...paginationQuery,
  search: z.string().trim().max(100).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  planId: uuid.optional(),
});

const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug,
  planId: uuid,
  admin: z.object({
    name: z.string().trim().min(1).max(120),
    email,
    password,
  }),
});

const updateTenantSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    planId: uuid.optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, 'Provide at least one field to update');

async function assertActivePlan(planId, db = prisma) {
  const plan = await db.plan.findUnique({ where: { id: planId }, select: { isActive: true } });
  if (!plan) throw AppError.badRequest('Plan does not exist');
  if (!plan.isActive) throw AppError.badRequest('Plan is inactive and cannot be assigned');
}

router.get('/tenants', validate({ query: listQuery }), async (req, res) => {
  const { search, status, planId, ...page } = req.valid.query;
  const where = {
    ...(status && { status }),
    ...(planId && { planId }),
    ...(search && {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
      ],
    }),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.tenant.findMany({ where, orderBy: { createdAt: 'desc' }, select: tenantSelect, ...toSkipTake(page) }),
    prisma.tenant.count({ where }),
  ]);
  res.json({ data: rows.map(toTenantDto), meta: pageMeta(page, total) });
});

router.get('/tenants/:id', validate({ params: idParams }), async (req, res) => {
  const tenant = await prisma.tenant.findUnique({ where: { id: req.valid.params.id }, select: tenantSelect });
  if (!tenant) throw AppError.notFound('Tenant not found');
  res.json({ data: toTenantDto(tenant) });
});

/**
 * POST /admin/tenants: onboard a new organization together with its first
 * Tenant Admin, in one transaction (no tenant without an admin). If the admin
 * email already belongs to a user, that user is attached instead of
 * duplicated, and their existing password is left unchanged.
 */
router.post('/tenants', validate({ body: createTenantSchema }), async (req, res) => {
  const { admin, ...tenantData } = req.valid.body;
  const passwordHash = await bcrypt.hash(admin.password, 10);

  const tenant = await prisma.$transaction(async (tx) => {
    await assertActivePlan(tenantData.planId, tx);
    const created = await tx.tenant.create({ data: tenantData });

    let user = await tx.user.findUnique({ where: { email: admin.email } });
    if (user?.isSuperAdmin) throw AppError.badRequest('A Super Admin cannot be a tenant member');
    if (!user) user = await tx.user.create({ data: { email: admin.email, name: admin.name, passwordHash } });

    await tx.membership.create({ data: { userId: user.id, tenantId: created.id, role: 'TENANT_ADMIN' } });
    return tx.tenant.findUnique({ where: { id: created.id }, select: tenantSelect });
  });

  res.status(201).json({ data: toTenantDto(tenant) });
});

/** PATCH /admin/tenants/:id: rename, change plan (upgrade/downgrade) or suspend. */
router.patch('/tenants/:id', validate({ params: idParams, body: updateTenantSchema }), async (req, res) => {
  if (req.valid.body.planId) await assertActivePlan(req.valid.body.planId);
  const tenant = await prisma.tenant.update({
    where: { id: req.valid.params.id },
    data: req.valid.body,
    select: tenantSelect,
  });
  res.json({ data: toTenantDto(tenant) });
});

module.exports = router;
