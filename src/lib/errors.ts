/** Every state a caller may see. The HTTP status is part of the contract. */
export const ERROR_STATUS = {
  BAD_REQUEST: 400,
  AMBIGUOUS_TIME: 400,
  INVALID_TIME: 400,
  NOT_SIGNED_IN: 401,
  FORBIDDEN: 403,
  CROSS_SITE: 403,
  OWNER_CHECK_REQUIRED: 403,
  WRONG_ACCOUNT: 403,
  NOT_FOUND: 404,
  UNKNOWN_CODE: 404,
  FEATURE_DISABLED: 404,
  ALREADY_REVERSED: 409,
  ALREADY_CLAIMED: 409,
  ALREADY_CHECKED_IN: 409,
  ALREADY_ISSUED: 409,
  IDEMPOTENCY_MISMATCH: 409,
  STALE_CONFIRMATION: 409,
  INSUFFICIENT_BALANCE: 409,
  AMOUNT_TOO_HIGH: 409,
  OVERLAPPING_PERIOD: 409,
  NOT_ALLOWED_NOW: 409,
  EXPIRED: 409,
  NOT_STARTED: 409,
  FROZEN: 409,
  REVOKED: 409,
  VOID: 409,
  UNCLAIMED: 409,
  WRONG_COURT: 409,
  WRONG_DURATION: 409,
  WRONG_MEMBER: 409,
  WRONG_VENUE: 409,
  NEEDS_REVIEW: 409,
  LINK_EXPIRED: 410,
  RATE_LIMITED: 429,
  PROVIDER_PENDING: 503,
  INTEGRATION_UNAVAILABLE: 503,
  REDEMPTION_PAUSED: 503,
  INTERNAL: 500,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    /** Safe to return to the caller. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'AppError';
  }
  get status() {
    return ERROR_STATUS[this.code];
  }
}
export const fail = (code: ErrorCode, details?: Record<string, unknown>): never => {
  throw new AppError(code, details);
};
