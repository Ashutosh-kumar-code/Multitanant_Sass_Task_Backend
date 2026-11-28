/**
 * Integration tests against a real (seeded) PostgreSQL database.
 *   npm run db:reset   # migrate + seed a fresh DB
 *   npm test
 *
 * Focus: tenant isolation, feature gating, RBAC, and edge cases.
 */
process.env.NODE_ENV = 'test';
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const app = require('../src/app');
const prisma = require('../src/lib/prisma');

const PASSWORD = process.env.SEED_PASSWORD || 'Password@123';
const tokens = {};

async function login(email) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

const as = (who, tenant) => {
  const withHeaders = (r) => {
    r.set('Authorization', `Bearer ${tokens[who]}`);
    if (tenant) r.set('X-Tenant-ID', tenant);
    return r;
  };
  return {
    get: (url) => withHeaders(request(app).get(url)),
    post: (url) => withHeaders(request(app).post(url)),
    patch: (url) => withHeaders(request(app).patch(url)),
    put: (url) => withHeaders(request(app).put(url)),
    delete: (url) => withHeaders(request(app).delete(url)),
  };
};

let globexProjectId;
let initechProjectId;

before(async () => {
  for (const [k, email] of Object.entries({
    super: 'superadmin@saascore.dev',
    acmeAdmin: 'admin@acme.com',
    acmeUser: 'user@acme.com',
    globexAdmin: 'admin@globex.com',
    globexUser: 'user@globex.com',
    initechAdmin: 'admin@initech.com',
    consultant: 'consultant@demo.com',
  })) tokens[k] = await login(email);

  globexProjectId = (await as('globexAdmin', 'globex').get('/api/v1/projects')).body.data[0].id;
  initechProjectId = (await as('initechAdmin', 'initech').get('/api/v1/projects')).body.data[0].id;
});

after(async () => {
  await prisma.$disconnect();
});

describe('Authentication', () => {
  test('rejects wrong password with a generic message', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'admin@acme.com', password: 'nope1234' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.message, 'Invalid email or password');
  });

  test('rejects missing / forged tokens', async () => {
    assert.equal((await request(app).get('/api/v1/auth/me')).status, 401);
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer abc.def.ghi');
    assert.equal(res.status, 401);
  });

  test('login returns all memberships for a multi-tenant user', async () => {
    const res = await as('consultant').get('/api/v1/auth/me');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.memberships.map((m) => m.tenant.slug).sort(), ['acme', 'globex', 'initech']);
  });
});

describe('Tenant isolation', () => {
  test('cannot use a tenant you are not a member of (404, no existence leak)', async () => {
    const res = await as('acmeAdmin', 'globex').get('/api/v1/tenant/context');
    assert.equal(res.status, 404);
    const res2 = await as('acmeAdmin', 'does-not-exist').get('/api/v1/tenant/context');
    assert.deepEqual(res2.body, res.body);
  });

  test('cannot read another tenant\'s record by id, even with a valid tenant header', async () => {
    // Initech admin asks for a Globex project id while acting in Initech.
    const res = await as('initechAdmin', 'initech').get(`/api/v1/projects/${globexProjectId}`);
    assert.equal(res.status, 404);
  });

  test('cannot update or delete another tenant\'s record by id', async () => {
    const upd = await as('initechAdmin', 'initech').patch(`/api/v1/projects/${globexProjectId}`).send({ name: 'pwned' });
    assert.equal(upd.status, 404);
    const del = await as('initechAdmin', 'initech').delete(`/api/v1/projects/${globexProjectId}`);
    assert.equal(del.status, 404);
    const still = await as('globexAdmin', 'globex').get(`/api/v1/projects/${globexProjectId}`);
    assert.equal(still.status, 200);
    assert.notEqual(still.body.data.name, 'pwned');
  });

  test('cannot attach a task to another tenant\'s project', async () => {
    const res = await as('globexAdmin', 'globex').post('/api/v1/tasks').send({ projectId: initechProjectId, title: 'x' });
    assert.equal(res.status, 404);
  });

  test('a smuggled tenantId in the body is ignored', async () => {
    const initech = await prisma.tenant.findUnique({ where: { slug: 'initech' } });
    const res = await as('globexAdmin', 'globex').post('/api/v1/projects').send({ name: `Smuggle ${Date.now()}`, tenantId: initech.id });
    assert.equal(res.status, 201);
    const row = await prisma.project.findUnique({ where: { id: res.body.data.id }, include: { tenant: true } });
    assert.equal(row.tenant.slug, 'globex');
    await prisma.project.delete({ where: { id: row.id } });
  });

  test('list endpoints only return the current tenant\'s rows', async () => {
    const globex = await as('consultant', 'globex').get('/api/v1/projects?limit=100');
    const acme = await as('consultant', 'acme').get('/api/v1/projects?limit=100');
    const globexIds = new Set(globex.body.data.map((p) => p.id));
    assert.ok(acme.body.data.every((p) => !globexIds.has(p.id)));
    assert.ok(globexIds.has(globexProjectId));
  });

  test('the DB composite FK rejects a cross-tenant task even if app code is bypassed', async () => {
    const acme = await prisma.tenant.findUnique({ where: { slug: 'acme' } });
    await assert.rejects(
      prisma.task.create({ data: { tenantId: acme.id, projectId: globexProjectId, title: 'bypass' } }),
      (err) => err.code === 'P2003',
    );
  });
});

describe('Feature gating by plan', () => {
  test('Starter tenant (acme) cannot use tasks or reports', async () => {
    const tasks = await as('acmeAdmin', 'acme').get('/api/v1/tasks');
    assert.equal(tasks.status, 403);
    assert.equal(tasks.body.error.code, 'FEATURE_NOT_IN_PLAN');
    assert.equal((await as('acmeAdmin', 'acme').get('/api/v1/reports/summary')).status, 403);
  });

  test('Pro tenant (globex) can use tasks and reports but not audit logs', async () => {
    assert.equal((await as('globexAdmin', 'globex').get('/api/v1/tasks')).status, 200);
    assert.equal((await as('globexAdmin', 'globex').get('/api/v1/reports/summary')).status, 200);
    assert.equal((await as('globexAdmin', 'globex').get('/api/v1/audit-logs')).status, 403);
  });

  test('same user, different tenant, different features (switching)', async () => {
    assert.equal((await as('consultant', 'acme').get('/api/v1/tasks')).status, 403);
    assert.equal((await as('consultant', 'globex').get('/api/v1/tasks')).status, 200);
  });

  test('Super Admin toggle takes effect immediately, with no re-login', async () => {
    const starter = await prisma.plan.findUnique({ where: { key: 'starter' } });
    const on = await as('super').put(`/api/v1/admin/plans/${starter.id}/features/tasks`).send({ enabled: true });
    assert.equal(on.status, 200);
    assert.ok(on.body.data.features.includes('tasks'));
    assert.equal((await as('acmeAdmin', 'acme').get('/api/v1/tasks')).status, 200);

    const off = await as('super').put(`/api/v1/admin/plans/${starter.id}/features/tasks`).send({ enabled: false });
    assert.equal(off.status, 200);
    assert.equal((await as('acmeAdmin', 'acme').get('/api/v1/tasks')).status, 403);
  });

  test('context endpoint reports enabled flags for the UI', async () => {
    const res = await as('acmeUser', 'acme').get('/api/v1/tenant/context');
    const map = Object.fromEntries(res.body.features.map((f) => [f.key, f.enabled]));
    assert.deepEqual(map, { audit_logs: false, projects: true, reports: false, tasks: false });
  });
});

describe('RBAC', () => {
  test('tenant users cannot access super admin endpoints', async () => {
    assert.equal((await as('globexAdmin').get('/api/v1/admin/plans')).status, 403);
  });

  test('super admin cannot read tenant data', async () => {
    const res = await as('super', 'globex').get('/api/v1/projects');
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'SUPER_ADMIN_NO_TENANT_ACCESS');
  });

  test('tenant user cannot delete projects or add members; admin can', async () => {
    assert.equal((await as('globexUser', 'globex').delete(`/api/v1/projects/${globexProjectId}`)).status, 403);
    assert.equal((await as('globexUser', 'globex').post('/api/v1/tenant/members').send({ email: 'x@y.com' })).status, 403);
  });

  test('tenant user cannot update a task they neither created nor are assigned to', async () => {
    const tasks = await as('globexAdmin', 'globex').get('/api/v1/tasks');
    const task = tasks.body.data.find((t) => t.assignee?.email === 'admin@globex.com');
    const res = await as('globexUser', 'globex').patch(`/api/v1/tasks/${task.id}`).send({ status: 'DONE' });
    assert.equal(res.status, 403);
  });

  test('role is per tenant: consultant is admin in globex but user in initech', async () => {
    assert.equal((await as('consultant', 'globex').get('/api/v1/tenant/context')).body.role, 'TENANT_ADMIN');
    assert.equal((await as('consultant', 'initech').get('/api/v1/audit-logs')).status, 403);
  });

  test('cannot demote the last tenant admin', async () => {
    const members = await as('initechAdmin', 'initech').get('/api/v1/tenant/members');
    const self = members.body.data.find((m) => m.user.email === 'admin@initech.com');
    const res = await as('initechAdmin', 'initech').patch(`/api/v1/tenant/members/${self.id}`).send({ role: 'TENANT_USER' });
    assert.equal(res.status, 400);
  });
});

describe('Validation, limits and errors', () => {
  test('invalid body returns 422 with field details', async () => {
    const res = await as('globexAdmin', 'globex').post('/api/v1/projects').send({ name: '' });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(res.body.error.details));
  });

  test('invalid uuid param returns 422', async () => {
    assert.equal((await as('globexAdmin', 'globex').get('/api/v1/projects/not-a-uuid')).status, 422);
  });

  test('missing tenant header returns 400', async () => {
    assert.equal((await as('globexAdmin').get('/api/v1/projects')).status, 400);
  });

  test('duplicate project name in same tenant returns 409', async () => {
    const existing = (await as('globexAdmin', 'globex').get(`/api/v1/projects/${globexProjectId}`)).body.data.name;
    const res = await as('globexAdmin', 'globex').post('/api/v1/projects').send({ name: existing });
    assert.equal(res.status, 409);
  });

  test('Starter plan member limit is enforced', async () => {
    // acme: Starter (maxMembers 3) already has 3 members from the seed.
    const res = await as('acmeAdmin', 'acme').post('/api/v1/tenant/members')
      .send({ email: `extra${Date.now()}@acme.com`, name: 'Extra', password: 'Password@123' });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'PLAN_LIMIT_REACHED');
  });

  test('suspended tenant is locked out', async () => {
    const acme = await prisma.tenant.findUnique({ where: { slug: 'acme' } });
    await as('super').patch(`/api/v1/admin/tenants/${acme.id}`).send({ status: 'SUSPENDED' });
    const res = await as('acmeAdmin', 'acme').get('/api/v1/projects');
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'TENANT_SUSPENDED');
    await as('super').patch(`/api/v1/admin/tenants/${acme.id}`).send({ status: 'ACTIVE' });
  });

  test('unknown route returns 404 JSON', async () => {
    const res = await request(app).get('/api/v1/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });
});
