/** Reusable Zod building blocks. */
const { z } = require('zod');

const uuid = z.string().uuid('Must be a valid UUID');
const idParams = z.object({ id: uuid });
const email = z.string().trim().toLowerCase().email().max(255);
// Min 8 chars with at least one letter and one digit.
const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters') // bcrypt only uses the first 72 bytes
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a digit');
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug may contain lowercase letters, digits and single hyphens');

module.exports = { z, uuid, idParams, email, password, slug };
