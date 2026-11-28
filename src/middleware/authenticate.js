const prisma = require('../lib/prisma');
const AppError = require('../utils/AppError');
const { verifyAccessToken } = require('../utils/jwt');

/**
 * Verifies the Bearer JWT and loads the user. Re-reading the user on every
 * request means a deactivated account is locked out immediately, even if it
 * still holds an unexpired token.
 */
async function authenticate(req, _res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw AppError.unauthorized();

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    throw AppError.unauthorized(err.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token');
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { id: true, email: true, name: true, isSuperAdmin: true, isActive: true },
  });
  if (!user || !user.isActive) throw AppError.unauthorized('Account not found or disabled');

  req.user = user;
  next();
}

module.exports = authenticate;
