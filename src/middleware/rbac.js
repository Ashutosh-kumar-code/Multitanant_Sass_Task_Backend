/**
 * Role-based access control.
 *
 * Two independent role axes:
 *   1. Platform role: user.isSuperAdmin. Gates /admin/* (plans, features, tenants).
 *   2. Tenant role:   membership.role (TENANT_ADMIN | TENANT_USER), resolved per
 *      request by resolveTenant. Gates actions inside a tenant.
 */
const AppError = require('../utils/AppError');

const ROLES = Object.freeze({
  TENANT_ADMIN: 'TENANT_ADMIN',
  TENANT_USER: 'TENANT_USER',
});

function requireSuperAdmin(req, _res, next) {
  if (!req.user?.isSuperAdmin) throw AppError.forbidden('Super Admin privileges required');
  next();
}

/** Must run after resolveTenant. */
function requireTenantRole(...allowed) {
  return (req, _res, next) => {
    if (!req.membership || !allowed.includes(req.membership.role)) {
      throw AppError.forbidden(`Requires tenant role: ${allowed.join(' or ')}`);
    }
    next();
  };
}

module.exports = { ROLES, requireSuperAdmin, requireTenantRole };
