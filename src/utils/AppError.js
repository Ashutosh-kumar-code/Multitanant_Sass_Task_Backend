/**
 * Operational (expected) error with an HTTP status and a stable machine code.
 * Anything that is not an AppError is treated as a bug and returned as 500.
 */
class AppError extends Error {
  constructor(statusCode, message, code = 'ERROR', details) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(msg = 'Bad request', details) {
    return new AppError(400, msg, 'BAD_REQUEST', details);
  }

  static unauthorized(msg = 'Authentication required') {
    return new AppError(401, msg, 'UNAUTHORIZED');
  }

  static forbidden(msg = 'You do not have permission to perform this action', code = 'FORBIDDEN') {
    return new AppError(403, msg, code);
  }

  static notFound(msg = 'Resource not found') {
    return new AppError(404, msg, 'NOT_FOUND');
  }

  static conflict(msg = 'Resource already exists') {
    return new AppError(409, msg, 'CONFLICT');
  }
}

module.exports = AppError;
