const jwt = require('jsonwebtoken');
const env = require('../config/env');

const ISSUER = 'saas-core-api';
const AUDIENCE = 'saas-core-client';

/**
 * The token proves identity only (who you are). It deliberately does NOT
 * contain tenant roles or plan features: those are loaded from the DB on each
 * request, so a role change, plan downgrade or tenant suspension takes effect
 * immediately instead of when the token expires.
 */
function signAccessToken(user) {
  return jwt.sign({ sub: user.id }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithm: 'HS256',
  });
}

function verifyAccessToken(token) {
  // Pinning the algorithm prevents "alg: none" / algorithm-confusion attacks.
  return jwt.verify(token, env.JWT_SECRET, {
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithms: ['HS256'],
  });
}

module.exports = { signAccessToken, verifyAccessToken };
