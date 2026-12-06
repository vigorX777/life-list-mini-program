class AppError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.details = details
  }
}

const STATUS_BY_CODE = {
  VALIDATION_FAILED: 400,
  UNKNOWN_ACTION: 400,
  UNAUTHENTICATED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  CONTENT_REJECTED: 400,
  WECHAT_UPSTREAM_FAILED: 502,
  CONTENT_CHECK_UNAVAILABLE: 503,
  CONFIG_REQUIRED: 503,
}

function statusFor(error) {
  return STATUS_BY_CODE[error && error.code] || 500
}

function publicError(error) {
  const known = error instanceof AppError
  return {
    ok: false,
    error: {
      code: known ? error.code : 'INTERNAL_ERROR',
      message: known ? error.message : '服务暂时不可用，请稍后重试',
      ...(known && error.details !== undefined ? { details: error.details } : {}),
    },
  }
}

module.exports = { AppError, publicError, statusFor }
