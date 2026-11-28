/**
 * Single shared PrismaClient (connection pool) for the whole process.
 * This "raw" client is NOT tenant-scoped: only platform-level code
 * (auth, super admin, tenant resolution) should import it directly.
 * Tenant-level code uses `req.db` (see tenantPrisma.js).
 */
const { PrismaClient } = require('@prisma/client');
const env = require('../config/env');

// Query errors are not logged here: expected ones (unique violations, not
// found) are mapped to 4xx by the error handler, and unexpected ones are
// logged there with request context.
const prisma = new PrismaClient({
  log: env.NODE_ENV === 'test' ? [] : ['warn'],
});

module.exports = prisma;
