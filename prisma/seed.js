/**
 * Idempotent seed: safe to run on every deploy.
 *  - syncs the feature catalogue from code
 *  - creates 3 plans with different feature sets
 *  - creates the Super Admin, 3 tenants on different plans, their users,
 *    and some sample projects/tasks
 *
 * All demo accounts use SEED_PASSWORD (default "Password@123").
 */
require('dotenv').config({ quiet: true });
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { FEATURE_CATALOG } = require('../src/config/features');

const prisma = new PrismaClient();
const PASSWORD = process.env.SEED_PASSWORD || 'Password@123';

const PLANS = [
  { key: 'starter', name: 'Starter', description: 'For small teams getting started', priceCents: 0, maxMembers: 3, features: ['projects'] },
  { key: 'pro', name: 'Pro', description: 'Projects, tasks and reporting', priceCents: 2900, maxMembers: 10, features: ['projects', 'tasks', 'reports'] },
  { key: 'enterprise', name: 'Enterprise', description: 'Everything, including audit logs, unlimited members', priceCents: 9900, maxMembers: null, features: ['projects', 'tasks', 'reports', 'audit_logs'] },
];

const TENANTS = [
  { slug: 'acme', name: 'Acme Corp', plan: 'starter' },
  { slug: 'globex', name: 'Globex Inc', plan: 'pro' },
  { slug: 'initech', name: 'Initech', plan: 'enterprise' },
];

const USERS = [
  { email: 'superadmin@saascore.dev', name: 'Platform Super Admin', isSuperAdmin: true },
  { email: 'admin@acme.com', name: 'Alice (Acme Admin)', memberships: [['acme', 'TENANT_ADMIN']] },
  { email: 'user@acme.com', name: 'Aaron (Acme User)', memberships: [['acme', 'TENANT_USER']] },
  { email: 'admin@globex.com', name: 'Grace (Globex Admin)', memberships: [['globex', 'TENANT_ADMIN']] },
  { email: 'user@globex.com', name: 'Gary (Globex User)', memberships: [['globex', 'TENANT_USER']] },
  { email: 'admin@initech.com', name: 'Ian (Initech Admin)', memberships: [['initech', 'TENANT_ADMIN']] },
  // Belongs to all three tenants with different roles: demonstrates tenant switching.
  {
    email: 'consultant@demo.com',
    name: 'Casey (Multi-tenant Consultant)',
    memberships: [['acme', 'TENANT_USER'], ['globex', 'TENANT_ADMIN'], ['initech', 'TENANT_USER']],
  },
];

const SAMPLE_DATA = {
  acme: [{ name: 'Website Redesign', tasks: [] }, { name: 'Q1 Marketing', tasks: [] }],
  globex: [
    { name: 'Mobile App', tasks: [['Design login screen', 'DONE'], ['Implement push notifications', 'IN_PROGRESS'], ['App store listing', 'TODO']] },
    { name: 'Data Warehouse', tasks: [['Choose ETL tool', 'TODO']] },
  ],
  initech: [
    { name: 'TPS Reports Automation', tasks: [['Collect report templates', 'DONE'], ['Build generator', 'IN_PROGRESS']] },
  ],
};

async function main() {
  // 1. Feature catalogue
  for (const f of FEATURE_CATALOG) {
    await prisma.feature.upsert({ where: { key: f.key }, create: f, update: { name: f.name, description: f.description } });
  }
  const features = Object.fromEntries((await prisma.feature.findMany()).map((f) => [f.key, f.id]));

  // 2. Plans + their features (only created if missing, so Super Admin edits survive re-seeding)
  const plans = {};
  for (const { features: keys, ...p } of PLANS) {
    let plan = await prisma.plan.findUnique({ where: { key: p.key } });
    if (!plan) {
      plan = await prisma.plan.create({
        data: { ...p, features: { create: keys.map((k) => ({ featureId: features[k] })) } },
      });
    }
    plans[p.key] = plan.id;
  }

  // 3. Tenants (sample data is only added to tenants created in this run)
  const tenants = {};
  const newTenants = new Set();
  for (const t of TENANTS) {
    let tenant = await prisma.tenant.findUnique({ where: { slug: t.slug } });
    if (!tenant) {
      tenant = await prisma.tenant.create({ data: { slug: t.slug, name: t.name, planId: plans[t.plan] } });
      newTenants.add(t.slug);
    }
    tenants[t.slug] = tenant.id;
  }

  // 4. Users + memberships
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const users = {};
  for (const u of USERS) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      create: { email: u.email, name: u.name, passwordHash, isSuperAdmin: !!u.isSuperAdmin },
      update: {},
    });
    users[u.email] = user.id;
    for (const [slug, role] of u.memberships || []) {
      await prisma.membership.upsert({
        where: { userId_tenantId: { userId: user.id, tenantId: tenants[slug] } },
        create: { userId: user.id, tenantId: tenants[slug], role },
        update: {},
      });
    }
  }

  // 5. Sample projects/tasks
  for (const [slug, projects] of Object.entries(SAMPLE_DATA)) {
    if (!newTenants.has(slug)) continue;
    const tenantId = tenants[slug];
    const adminId = users[`admin@${slug}.com`];
    for (const p of projects) {
      const project = await prisma.project.create({ data: { tenantId, name: p.name, createdById: adminId } });
      for (const [title, status] of p.tasks) {
        await prisma.task.create({
          data: { tenantId, projectId: project.id, title, status, createdById: adminId, assigneeId: adminId },
        });
      }
    }
  }

  console.log('Seed complete. Demo password for all accounts:', PASSWORD);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
