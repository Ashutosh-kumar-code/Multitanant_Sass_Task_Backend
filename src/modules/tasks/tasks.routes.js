/**
 * Tasks module (feature: "tasks").
 * Mounted at /api/v1/tasks behind authenticate -> resolveTenant -> requireFeature('tasks').
 *
 * RBAC inside the tenant:
 *   TENANT_ADMIN: full control.
 *   TENANT_USER:  can create tasks; can update only tasks they created or
 *                 are assigned to; cannot delete.
 */
const { Router } = require('express');
const validate = require('../../middleware/validate');
const { ROLES, requireTenantRole } = require('../../middleware/rbac');
const AppError = require('../../utils/AppError');
const { recordAudit } = require('../../utils/audit');
const { paginationQuery, toSkipTake, pageMeta } = require('../../utils/pagination');
const { z, idParams, uuid } = require('../../utils/schemas');

const router = Router();
const STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'];

const taskSelect = {
  id: true, title: true, description: true, status: true, dueDate: true, createdAt: true, updatedAt: true,
  createdById: true,
  project: { select: { id: true, name: true } },
  assignee: { select: { id: true, name: true, email: true } },
};

const listQuery = z.object({
  ...paginationQuery,
  projectId: uuid.optional(),
  status: z.enum(STATUSES).optional(),
  assigneeId: uuid.optional(),
  mine: z.enum(['true', 'false']).optional(),
});

const createSchema = z.object({
  projectId: uuid,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(STATUSES).default('TODO'),
  dueDate: z.coerce.date().nullable().optional(),
  assigneeId: uuid.nullable().optional(),
});

const updateSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    status: z.enum(STATUSES).optional(),
    dueDate: z.coerce.date().nullable().optional(),
    assigneeId: uuid.nullable().optional(),
  })
  .refine((o) => Object.keys(o).length > 0, 'Provide at least one field to update');

/**
 * An assignee must be a member of THIS tenant. Without this check a user could
 * assign a task to (and leak its title to) someone outside the organization.
 */
async function assertAssigneeIsMember(db, assigneeId) {
  if (!assigneeId) return;
  const member = await db.membership.findFirst({ where: { userId: assigneeId }, select: { id: true } });
  if (!member) throw AppError.badRequest('Assignee is not a member of this tenant');
}

router.get('/', validate({ query: listQuery }), async (req, res) => {
  const { projectId, status, assigneeId, mine, ...page } = req.valid.query;
  const where = {
    ...(projectId && { projectId }),
    ...(status && { status }),
    ...(assigneeId && { assigneeId }),
    ...(mine === 'true' && { assigneeId: req.user.id }),
  };
  const [rows, total] = await Promise.all([
    req.db.task.findMany({ where, orderBy: { createdAt: 'desc' }, select: taskSelect, ...toSkipTake(page) }),
    req.db.task.count({ where }),
  ]);
  res.json({ data: rows, meta: pageMeta(page, total) });
});

router.get('/:id', validate({ params: idParams }), async (req, res) => {
  const task = await req.db.task.findUnique({ where: { id: req.valid.params.id }, select: taskSelect });
  if (!task) throw AppError.notFound('Task not found');
  res.json({ data: task });
});

router.post('/', validate({ body: createSchema }), async (req, res) => {
  const body = req.valid.body;

  // Scoped lookup: another tenant's project id is "not found". The composite
  // FK (projectId, tenantId) would reject it at the DB level anyway.
  const project = await req.db.project.findUnique({ where: { id: body.projectId }, select: { status: true } });
  if (!project) throw AppError.notFound('Project not found');
  if (project.status === 'ARCHIVED') throw AppError.badRequest('Cannot add tasks to an archived project');
  await assertAssigneeIsMember(req.db, body.assigneeId);

  const task = await req.db.task.create({
    data: { ...body, createdById: req.user.id },
    select: taskSelect,
  });
  await recordAudit(req, { action: 'task.created', entity: 'task', entityId: task.id, metadata: { title: task.title } });
  res.status(201).json({ data: task });
});

router.patch('/:id', validate({ params: idParams, body: updateSchema }), async (req, res) => {
  const { id } = req.valid.params;
  const existing = await req.db.task.findUnique({ where: { id }, select: { createdById: true, assigneeId: true } });
  if (!existing) throw AppError.notFound('Task not found');

  const isAdmin = req.membership.role === ROLES.TENANT_ADMIN;
  const isOwner = existing.createdById === req.user.id || existing.assigneeId === req.user.id;
  if (!isAdmin && !isOwner) throw AppError.forbidden('You can only update tasks you created or are assigned to');

  await assertAssigneeIsMember(req.db, req.valid.body.assigneeId);

  const task = await req.db.task.update({ where: { id }, data: req.valid.body, select: taskSelect });
  await recordAudit(req, { action: 'task.updated', entity: 'task', entityId: id, metadata: req.valid.body });
  res.json({ data: task });
});

router.delete('/:id', requireTenantRole(ROLES.TENANT_ADMIN), validate({ params: idParams }), async (req, res) => {
  const { id } = req.valid.params;
  const task = await req.db.task.delete({ where: { id }, select: { title: true } });
  await recordAudit(req, { action: 'task.deleted', entity: 'task', entityId: id, metadata: { title: task.title } });
  res.status(204).end();
});

module.exports = router;
