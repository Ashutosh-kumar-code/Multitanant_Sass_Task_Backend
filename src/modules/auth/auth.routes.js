const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const prisma = require('../../lib/prisma');
const authenticate = require('../../middleware/authenticate');
const validate = require('../../middleware/validate');
const AppError = require('../../utils/AppError');
const { signAccessToken } = require('../../utils/jwt');
const { z, email } = require('../../utils/schemas');

const router = Router();

// Brute-force protection on the credential endpoint only.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many login attempts, try again later' } },
});

const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required').max(200),
});

// A real bcrypt hash compared against when the email is unknown, so the
// response time doesn't reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-password', 10);

/** The tenants a user can switch between, with their role and plan in each. */
async function getMemberships(userId) {
  const rows = await prisma.membership.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      role: true,
      tenant: {
        select: {
          id: true, name: true, slug: true, status: true,
          plan: { select: { key: true, name: true } },
        },
      },
    },
  });
  return rows.map((m) => ({ role: m.role, tenant: m.tenant }));
}

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, isSuperAdmin: u.isSuperAdmin };
}

/** POST /auth/login: exchange email + password for a JWT. */
router.post('/login', loginLimiter, validate({ body: loginSchema }), async (req, res) => {
  const { email: mail, password } = req.valid.body;

  const user = await prisma.user.findUnique({ where: { email: mail } });
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw AppError.unauthorized('Invalid email or password');
  if (!user.isActive) throw AppError.unauthorized('Account is disabled');

  res.json({
    token: signAccessToken(user),
    user: publicUser(user),
    memberships: user.isSuperAdmin ? [] : await getMemberships(user.id),
  });
});

/** GET /auth/me: the current user and the tenants they can switch to. */
router.get('/me', authenticate, async (req, res) => {
  res.json({
    user: publicUser(req.user),
    memberships: req.user.isSuperAdmin ? [] : await getMemberships(req.user.id),
  });
});

module.exports = router;
