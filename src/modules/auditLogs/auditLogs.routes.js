/**
 * Audit Logs module (feature: "audit_logs"), readable by Tenant Admins only.
 */
const { Router } = require('express');
const validate = require('../../middleware/validate');
const { ROLES, requireTenantRole } = require('../../middleware/rbac');
const { paginationQuery, toSkipTake, pageMeta } = require('../../utils/pagination');
const { z } = require('../../utils/schemas');

const router = Router();

const listQuery = z.object({
  ...paginationQuery,
  entity: z.string().trim().max(60).optional(),
});

router.get('/', requireTenantRole(ROLES.TENANT_ADMIN), validate({ query: listQuery }), async (req, res) => {
  const { entity, ...page } = req.valid.query;
  const where = entity ? { entity } : {};
  const [rows, total] = await Promise.all([
    req.db.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, action: true, entity: true, entityId: true, metadata: true, createdAt: true,
        actor: { select: { id: true, name: true, email: true } },
      },
      ...toSkipTake(page),
    }),
    req.db.auditLog.count({ where }),
  ]);
  res.json({ data: rows, meta: pageMeta(page, total) });
});

module.exports = router;
