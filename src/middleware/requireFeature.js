/**
 * Feature gating: blocks the route unless the tenant's current plan has the
 * feature enabled. Runs after resolveTenant, which loaded the enabled
 * features fresh from the DB, so a Super Admin toggle applies on the very
 * next request.
 *
 * The frontend reads the same list from GET /tenant/context to hide or lock
 * UI, but this middleware is the actual enforcement; hiding a button is
 * only UX.
 */
const AppError = require('../utils/AppError');

function requireFeature(featureKey) {
  return (req, _res, next) => {
    if (!req.features?.has(featureKey)) {
      const err = AppError.forbidden(
        `The "${featureKey}" module is not included in your ${req.tenant?.plan?.name ?? 'current'} plan`,
        'FEATURE_NOT_IN_PLAN',
      );
      err.details = { feature: featureKey, plan: req.tenant?.plan?.key };
      throw err;
    }
    next();
  };
}

module.exports = requireFeature;
