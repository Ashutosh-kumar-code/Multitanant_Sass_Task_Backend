/**
 * Reports module (feature: "reports"). Aggregate queries, all tenant-scoped.
 * groupBy/count run through req.db, so the aggregates only ever cover the
 * current tenant's rows.
 */
const { Router } = require('express');

const router = Router();

function toCounts(groups, keys) {
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const g of groups) out[g.status] = g._count._all;
  return out;
}

router.get('/summary', async (req, res) => {
  const now = new Date();
  const [projectGroups, taskGroups, overdue, members, topAssignees] = await Promise.all([
    req.db.project.groupBy({ by: ['status'], _count: { _all: true } }),
    req.db.task.groupBy({ by: ['status'], _count: { _all: true } }),
    req.db.task.count({ where: { status: { not: 'DONE' }, dueDate: { lt: now } } }),
    req.db.membership.count(),
    req.db.task.groupBy({
      by: ['assigneeId'],
      where: { assigneeId: { not: null }, status: { not: 'DONE' } },
      _count: { _all: true },
      orderBy: { _count: { assigneeId: 'desc' } },
      take: 5,
    }),
  ]);

  const projects = toCounts(projectGroups, ['ACTIVE', 'ARCHIVED']);
  const tasks = toCounts(taskGroups, ['TODO', 'IN_PROGRESS', 'DONE']);
  const totalTasks = tasks.TODO + tasks.IN_PROGRESS + tasks.DONE;

  // Assignees are guaranteed tenant members (enforced on write); names come
  // from the members of this tenant only.
  const people = await req.db.membership.findMany({
    where: { userId: { in: topAssignees.map((a) => a.assigneeId) } },
    select: { user: { select: { id: true, name: true } } },
  });
  const nameById = Object.fromEntries(people.map((p) => [p.user.id, p.user.name]));

  res.json({
    data: {
      members,
      projects: { ...projects, total: projects.ACTIVE + projects.ARCHIVED },
      tasks: { ...tasks, total: totalTasks, overdue },
      completionRate: totalTasks ? Math.round((tasks.DONE / totalTasks) * 100) : 0,
      openTasksByAssignee: topAssignees.map((a) => ({
        userId: a.assigneeId,
        name: nameById[a.assigneeId] ?? 'Former member',
        openTasks: a._count._all,
      })),
    },
  });
});

module.exports = router;
