/**
 * Super Admin: subscription plans and per-plan feature toggles.
 * Mounted at /api/v1/admin (authenticate + requireSuperAdmin applied upstream).
 */
const { Router } = require('express');
const prisma = require('../../lib/prisma');
const validate = require('../../middleware/validate');
const AppError = require('../../utils/AppError');
const { z, idParams, uuid } = require('../../utils/schemas');

const router = Router();

const planSelect = {
  id: true, key: true, name: true, description: true, priceCents: true,
  maxMembers: true, isActive: true, createdAt: true, updatedAt: true,
  features: { select: { feature: { select: { key: true } } } },
  _count: { select: { tenants: true } },
};

function toPlanDto(p) {
  const { features, _count, ...rest } = p;
  return { ...rest, features: features.map((f) => f.feature.key).sort(), tenantCount: _count.tenants };
}

/** Resolve feature keys to ids, rejecting unknown keys with a 422. */
async function featureIdsFor(keys) {
  const unique = [...new Set(keys)];
  const rows = await prisma.feature.findMany({ where: { key: { in: unique } }, select: { id: true, key: true } });
  const missing = unique.filter((k) => !rows.some((r) => r.key === k));
  if (missing.length) throw new AppError(422, `Unknown feature(s): ${missing.join(', ')}`, 'VALIDATION_ERROR');
  return rows.map((r) => r.id);
}

const planBody = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  priceCents: z.number().int().min(0).max(100_000_000),
  maxMembers: z.number().int().min(1).max(100_000).nullable().optional(),
  isActive: z.boolean().optional(),
};

const createPlanSchema = z.object({
  key: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,50}$/, 'Key: 2-50 chars of a-z, 0-9, _ or -'),
  ...planBody,
  featureKeys: z.array(z.string()).default([]),
});

const updatePlanSchema = z
  .object({
    name: planBody.name.optional(),
    description: planBody.description,
    priceCents: planBody.priceCents.optional(),
    maxMembers: planBody.maxMembers,
    isActive: planBody.isActive,
  })
  .refine((o) => Object.keys(o).length > 0, 'Provide at least one field to update');

// ── Features catalogue ──────────────────────────────────────────────────────

/** GET /admin/features: all gateable modules and how many plans include each. */
router.get('/features', async (_req, res) => {
  const features = await prisma.feature.findMany({
    orderBy: { name: 'asc' },
    select: { id: true, key: true, name: true, description: true, _count: { select: { plans: true } } },
  });
  res.json({ data: features.map(({ _count, ...f }) => ({ ...f, planCount: _count.plans })) });
});

// ── Plans ───────────────────────────────────────────────────────────────────

router.get('/plans', async (_req, res) => {
  const plans = await prisma.plan.findMany({ orderBy: { priceCents: 'asc' }, select: planSelect });
  res.json({ data: plans.map(toPlanDto) });
});

router.get('/plans/:id', validate({ params: idParams }), async (req, res) => {
  const plan = await prisma.plan.findUnique({ where: { id: req.valid.params.id }, select: planSelect });
  if (!plan) throw AppError.notFound('Plan not found');
  res.json({ data: toPlanDto(plan) });
});

router.post('/plans', validate({ body: createPlanSchema }), async (req, res) => {
  const { featureKeys, ...data } = req.valid.body;
  const featureIds = await featureIdsFor(featureKeys);
  const plan = await prisma.plan.create({
    data: { ...data, features: { create: featureIds.map((featureId) => ({ featureId })) } },
    select: planSelect,
  });
  res.status(201).json({ data: toPlanDto(plan) });
});

router.patch('/plans/:id', validate({ params: idParams, body: updatePlanSchema }), async (req, res) => {
  const plan = await prisma.plan.update({
    where: { id: req.valid.params.id },
    data: req.valid.body,
    select: planSelect,
  });
  res.json({ data: toPlanDto(plan) });
});

router.delete('/plans/:id', validate({ params: idParams }), async (req, res) => {
  const { id } = req.valid.params;
  const inUse = await prisma.tenant.count({ where: { planId: id } });
  if (inUse > 0) {
    throw AppError.conflict(`Plan is used by ${inUse} tenant(s). Move them to another plan or deactivate it instead.`);
  }
  await prisma.plan.delete({ where: { id } });
  res.status(204).end();
});

// ── Feature toggles ─────────────────────────────────────────────────────────

/**
 * PUT /admin/plans/:id/features/:featureKey  { "enabled": true|false }
 * Idempotent single toggle. Enabled = a plan_features row exists.
 */
router.put(
  '/plans/:id/features/:featureKey',
  validate({
    params: z.object({ id: uuid, featureKey: z.string().min(1).max(50) }),
    body: z.object({ enabled: z.boolean() }),
  }),
  async (req, res) => {
    const { id: planId, featureKey } = req.valid.params;
    const { enabled } = req.valid.body;

    const [plan, feature] = await Promise.all([
      prisma.plan.findUnique({ where: { id: planId }, select: { id: true } }),
      prisma.feature.findUnique({ where: { key: featureKey }, select: { id: true } }),
    ]);
    if (!plan) throw AppError.notFound('Plan not found');
    if (!feature) throw AppError.notFound(`Feature "${featureKey}" not found`);

    if (enabled) {
      await prisma.planFeature.upsert({
        where: { planId_featureId: { planId, featureId: feature.id } },
        create: { planId, featureId: feature.id },
        update: {},
      });
    } else {
      await prisma.planFeature.deleteMany({ where: { planId, featureId: feature.id } });
    }

    const updated = await prisma.plan.findUnique({ where: { id: planId }, select: planSelect });
    res.json({ data: toPlanDto(updated) });
  },
);

/** PUT /admin/plans/:id/features  { "featureKeys": [...] }: replace the whole set atomically. */
router.put(
  '/plans/:id/features',
  validate({ params: idParams, body: z.object({ featureKeys: z.array(z.string()) }) }),
  async (req, res) => {
    const { id: planId } = req.valid.params;
    const featureIds = await featureIdsFor(req.valid.body.featureKeys);

    const updated = await prisma.$transaction(async (tx) => {
      const exists = await tx.plan.findUnique({ where: { id: planId }, select: { id: true } });
      if (!exists) throw AppError.notFound('Plan not found');
      await tx.planFeature.deleteMany({ where: { planId } });
      await tx.planFeature.createMany({ data: featureIds.map((featureId) => ({ planId, featureId })) });
      return tx.plan.findUnique({ where: { id: planId }, select: planSelect });
    });
    res.json({ data: toPlanDto(updated) });
  },
);

module.exports = router;
