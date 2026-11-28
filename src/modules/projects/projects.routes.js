/**
 * Projects module (feature: "projects").
 * Mounted at /api/v1/projects behind authenticate -> resolveTenant -> requireFeature('projects').
 * Note there is no `tenantId` anywhere in this file: req.db adds it to every query.
 */
const { Router } = require('express');
const validate = require('../../middleware/validate');
const { ROLES, requireTenantRole } = require('../../middleware/rbac');
const AppError = require('../../utils/AppError');
const { recordAudit } = require('../../utils/audit');
const { paginationQuery, toSkipTake, pageMeta } = require('../../utils/pagination');
const { z, idParams } = require('../../utils/schemas');

const router = Router();

const projectSelect = {
  id: true, name: true, description: true, status: true, createdAt: true, updatedAt: true,
  createdBy: { select: { id: true, name: true } },
  _count: { select: { tasks: true } },
};

const listQuery = z.object({
  ...paginationQuery,
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  search: z.string().trim().max(100).optional(),
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(150),
  description: z.string().trim().max(2000).nullable().optional(),
});

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, 'Provide at least one field to update');

router.get('/', validate({ query: listQuery }), async (req, res) => {
  const { status, search, ...page } = req.valid.query;
  const where = {
    ...(status && { status }),
    ...(search && { name: { contains: search, mode: 'insensitive' } }),
  };
  const [rows, total] = await Promise.all([
    req.db.project.findMany({ where, orderBy: { createdAt: 'desc' }, select: projectSelect, ...toSkipTake(page) }),
    req.db.project.count({ where }),
  ]);
  res.json({ data: rows, meta: pageMeta(page, total) });
});

router.get('/:id', validate({ params: idParams }), async (req, res) => {
  const project = await req.db.project.findUnique({ where: { id: req.valid.params.id }, select: projectSelect });
  if (!project) throw AppError.notFound('Project not found'); // also what another tenant's id returns
  res.json({ data: project });
});

router.post('/', validate({ body: createSchema }), async (req, res) => {
  const project = await req.db.project.create({
    data: { ...req.valid.body, createdById: req.user.id },
    select: projectSelect,
  });
  await recordAudit(req, { action: 'project.created', entity: 'project', entityId: project.id, metadata: { name: project.name } });
  res.status(201).json({ data: project });
});

router.patch('/:id', validate({ params: idParams, body: updateSchema }), async (req, res) => {
  const project = await req.db.project.update({
    where: { id: req.valid.params.id },
    data: req.valid.body,
    select: projectSelect,
  });
  await recordAudit(req, { action: 'project.updated', entity: 'project', entityId: project.id, metadata: req.valid.body });
  res.json({ data: project });
});

router.delete('/:id', requireTenantRole(ROLES.TENANT_ADMIN), validate({ params: idParams }), async (req, res) => {
  const { id } = req.valid.params;
  const project = await req.db.project.delete({ where: { id }, select: { name: true } }); // tasks cascade
  await recordAudit(req, { action: 'project.deleted', entity: 'project', entityId: id, metadata: { name: project.name } });
  res.status(204).end();
});

module.exports = router;
