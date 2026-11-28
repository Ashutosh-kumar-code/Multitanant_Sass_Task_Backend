/**
 * Centralized error handling. Every error ends up here (Express 5 forwards
 * rejected promises from async handlers automatically) and is mapped to one
 * consistent JSON shape:
 *
 *   { "error": { "code": "NOT_FOUND", "message": "...", "details": ... } }
 */
const { ZodError } = require('zod');
const { Prisma } = require('@prisma/client');
const AppError = require('../utils/AppError');
const env = require('../config/env');

function mapPrismaError(err) {
  switch (err.code) {
    case 'P2002': // unique constraint
      return new AppError(409, `A record with this ${[].concat(err.meta?.target || 'value').join(', ')} already exists`, 'CONFLICT');
    case 'P2025': // record not found (update/delete), including "found but wrong tenant"
      return AppError.notFound();
    case 'P2003': // foreign key constraint (e.g. task -> project of another tenant)
      return AppError.badRequest('Referenced record does not exist');
    default:
      return null;
  }
}

function notFound(req, _res, next) {
  next(AppError.notFound(`Route ${req.method} ${req.originalUrl} not found`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let error = err;

  if (err instanceof ZodError) {
    error = new AppError(422, 'Validation failed', 'VALIDATION_ERROR',
      err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    error = mapPrismaError(err) || err;
  } else if (err.type === 'entity.parse.failed') {
    error = AppError.badRequest('Malformed JSON body');
  } else if (err.type === 'entity.too.large') {
    error = new AppError(413, 'Request body too large', 'PAYLOAD_TOO_LARGE');
  }

  if (!(error instanceof AppError)) {
    // Unexpected: log the full error server-side, never leak internals to the client.
    console.error(`[${req.method} ${req.originalUrl}]`, err);
    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong',
        ...(env.isProd ? {} : { debug: err.message }),
      },
    });
  }

  return res.status(error.statusCode).json({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    },
  });
}

module.exports = { errorHandler, notFound };
