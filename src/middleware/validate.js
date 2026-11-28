/**
 * Request validation with Zod.
 *
 *   router.post('/', validate({ body: createSchema }), handler)
 *
 * Parsed (coerced, defaulted, unknown-keys-stripped) values go to
 * `req.valid.body | query | params`. Handlers read only from req.valid, never
 * from raw req.body, so unexpected fields (e.g. a smuggled "tenantId" or
 * "role") never reach the DB layer. Validation failures throw a ZodError that
 * the central error handler turns into a 422.
 */
function validate(schemas) {
  return (req, _res, next) => {
    req.valid = req.valid || {};
    for (const part of ['params', 'query', 'body']) {
      if (schemas[part]) req.valid[part] = schemas[part].parse(req[part] ?? {});
    }
    next();
  };
}

module.exports = validate;
