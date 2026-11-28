/**
 * Tenant workspace: context + member management.
 * Mounted at /api/v1/tenant (authenticate + resolveTenant applied upstream).
 * All tenant-owned queries go through req.db (auto-scoped to req.tenant.id).
 */
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const prisma = require('../../lib/prisma');
const validate = require('../../middleware/validate');
const { ROLES, requireTenantRole } = require('../../middleware/rbac');
const AppError = require('../../utils/AppError');
const { recordAudit } = require('../../utils/audit');
const { z, idParams, email, password } = require('../../utils/schemas');

const router = Router();
const adminOnly = requireTenantRole(ROLES.TENANT_ADMIN);

/**
 * GET /tenant/context: everything the frontend needs to render the tenant
 * shell: tenant, the caller's role, the plan, and every module with an
 * `enabled` flag (so the UI can show locked modules as "upgrade to unlock").
 */
router.get('/context', async (req, res) => {
  const catalog = await prisma.feature.findMany({
    orderBy: { name: 'asc' },
    select: { key: true, name: true, description: true },
  });
  res.json({
    tenant: { id: req.tenant.id, name: req.tenant.name, slug: req.tenant.slug, status: req.tenant.status },
    role: req.membership.role,
    plan: req.tenant.plan,
    features: catalog.map((f) => ({ ...f, enabled: req.features.has(f.key) })),
  });
});

// ── Members ─────────────────────────────────────────────────────────────────

const memberSelect = {
  id: true, role: true, createdAt: true,
  user: { select: { id: true, name: true, email: true, isActive: true } },
};

const addMemberSchema = z.object({
  email,
  name: z.string().trim().min(1).max(120).optional(),
  password: password.optional(),
  role: z.enum([ROLES.TENANT_ADMIN, ROLES.TENANT_USER]).default(ROLES.TENANT_USER),
});

/** Prevents a tenant from ending up with zero admins (an unmanageable tenant). */
async function assertNotLastAdmin(db, membership) {
  if (membership.role !== ROLES.TENANT_ADMIN) return;
  const admins = await db.membership.count({ where: { role: ROLES.TENANT_ADMIN } });
  if (admins <= 1) throw AppError.badRequest('A tenant must keep at least one Tenant Admin');
}

router.get('/members', async (req, res) => {
  const members = await req.db.membership.findMany({ orderBy: { createdAt: 'asc' }, select: memberSelect });
  res.json({ data: members });
});

/**
 * POST /tenant/members: add a member (Tenant Admin only).
 * - Existing user (by email): attached to this tenant.
 * - New user: created; `name` and `password` are then required.
 * Enforces the plan's maxMembers limit.
 */
router.post('/members', adminOnly, validate({ body: addMemberSchema }), async (req, res) => {
  const body = req.valid.body;
  const { maxMembers } = req.tenant.plan;

  const member = await req.db.$transaction(async (tx) => {
    if (maxMembers != null) {
      const count = await tx.membership.count();
      if (count >= maxMembers) {
        throw AppError.forbidden(
          `Your ${req.tenant.plan.name} plan allows up to ${maxMembers} members. Upgrade to add more.`,
          'PLAN_LIMIT_REACHED',
        );
      }
    }

    let user = await tx.user.findUnique({ where: { email: body.email } });
    if (user?.isSuperAdmin) throw AppError.badRequest('A Super Admin cannot be added to a tenant');
    if (!user) {
      if (!body.name || !body.password) {
        throw new AppError(422, 'name and password are required when creating a new user', 'VALIDATION_ERROR');
      }
      user = await tx.user.create({
        data: { email: body.email, name: body.name, passwordHash: await bcrypt.hash(body.password, 10) },
      });
    }

    // tenantId is injected by the tenant-scoped client; the unique
    // (userId, tenantId) constraint turns a duplicate into a 409.
    const created = await tx.membership.create({ data: { userId: user.id, role: body.role }, select: memberSelect });
    await recordAudit(req, { action: 'member.added', entity: 'membership', entityId: created.id, metadata: { email: body.email, role: body.role } }, tx);
    return created;
  });

  res.status(201).json({ data: member });
});

router.patch(
  '/members/:id',
  adminOnly,
  validate({ params: idParams, body: z.object({ role: z.enum([ROLES.TENANT_ADMIN, ROLES.TENANT_USER]) }) }),
  async (req, res) => {
    const { id } = req.valid.params;
    const { role } = req.valid.body;

    const updated = await req.db.$transaction(async (tx) => {
      const target = await tx.membership.findUnique({ where: { id } });
      if (!target) throw AppError.notFound('Member not found');
      if (target.role === role) return tx.membership.findUnique({ where: { id }, select: memberSelect });
      if (role !== ROLES.TENANT_ADMIN) await assertNotLastAdmin(tx, target);

      const result = await tx.membership.update({ where: { id }, data: { role }, select: memberSelect });
      await recordAudit(req, { action: 'member.role_changed', entity: 'membership', entityId: id, metadata: { from: target.role, to: role } }, tx);
      return result;
    });
    res.json({ data: updated });
  },
);

router.delete('/members/:id', adminOnly, validate({ params: idParams }), async (req, res) => {
  const { id } = req.valid.params;
  await req.db.$transaction(async (tx) => {
    const target = await tx.membership.findUnique({ where: { id } });
    if (!target) throw AppError.notFound('Member not found');
    await assertNotLastAdmin(tx, target);
    await tx.membership.delete({ where: { id } });
    await recordAudit(req, { action: 'member.removed', entity: 'membership', entityId: id, metadata: { userId: target.userId } }, tx);
  });
  res.status(204).end();
});

module.exports = router;
