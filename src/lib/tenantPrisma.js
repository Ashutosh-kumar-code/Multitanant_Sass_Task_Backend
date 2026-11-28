/**
 * Tenant-scoped Prisma client: the core of query-level isolation.
 *
 * forTenant(tenantId) returns a Prisma client extension that intercepts every
 * query on tenant-owned models and forces `tenantId` into it:
 *   - reads / updateMany / deleteMany / count / aggregate / groupBy
 *       -> where.tenantId = X
 *   - findUnique / update / delete / upsert (unique-where operations)
 *       -> where.tenantId = X
 *      (Prisma 5 allows extra non-unique filters in a unique `where`, so a row
 *       with the right id but the wrong tenant is simply "not found")
 *   - create / createMany / upsert.create
 *       -> data.tenantId = X  (overrides anything the caller passed, so a
 *          client can never choose the tenant of a new row)
 *   - update / updateMany / upsert.update
 *       -> tenantId is stripped from the data (a row can't be moved across tenants)
 *
 * Route handlers only ever receive `req.db`, so forgetting a tenant filter in
 * a controller cannot leak data: the filter is applied below the controller.
 * DB-level composite foreign keys (see schema.prisma) are the second layer.
 *
 * Known limit (documented in README): nested writes/includes are scoped by
 * the relation itself (e.g. project -> tasks share the composite FK), not by
 * this extension. Controllers here only nest through tenant-safe relations.
 */
const prisma = require('./prisma');

/** Prisma model names that carry a tenantId column. */
const TENANT_MODELS = new Set(['Project', 'Task', 'AuditLog', 'Membership']);

const WHERE_OPS = new Set([
  'findFirst', 'findFirstOrThrow', 'findMany', 'findUnique', 'findUniqueOrThrow',
  'count', 'aggregate', 'groupBy', 'updateMany', 'deleteMany', 'update', 'delete', 'upsert',
]);

function withoutTenantId(data) {
  if (!data || typeof data !== 'object' || !('tenantId' in data)) return data;
  const { tenantId, ...rest } = data; // eslint-disable-line no-unused-vars
  return rest;
}

function scopeArgs(operation, args, tenantId) {
  const a = { ...(args || {}) };

  if (WHERE_OPS.has(operation)) {
    a.where = { ...(a.where || {}), tenantId };
  }

  switch (operation) {
    case 'create':
      a.data = { ...(a.data || {}), tenantId };
      break;
    case 'createMany': {
      const rows = Array.isArray(a.data) ? a.data : [a.data];
      a.data = rows.map((row) => ({ ...row, tenantId }));
      break;
    }
    case 'update':
    case 'updateMany':
      a.data = withoutTenantId(a.data);
      break;
    case 'upsert':
      a.create = { ...(a.create || {}), tenantId };
      a.update = withoutTenantId(a.update);
      break;
    default:
      break;
  }

  return a;
}

function forTenant(tenantId) {
  if (!tenantId) throw new Error('forTenant() called without a tenantId');

  return prisma.$extends({
    name: 'tenant-isolation',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          return query(scopeArgs(operation, args, tenantId));
        },
      },
    },
  });
}

module.exports = { forTenant, scopeArgs, TENANT_MODELS };
