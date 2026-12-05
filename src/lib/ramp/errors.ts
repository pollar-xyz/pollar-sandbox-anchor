export type RampErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'conflict'
  | 'too_small'
  | 'too_large'
  | 'no_market'
  | 'daily_limit'
  | 'no_liquidity'
  | 'not_associated'
  | 'not_ready'
  | 'invalid_state';

const HTTP_STATUS: Record<RampErrorCode, number> = {
  invalid_request: 400,
  not_found: 404,
  conflict: 409,
  invalid_state: 409,
  no_liquidity: 409,
  too_small: 422,
  too_large: 422,
  no_market: 422,
  daily_limit: 422,
  not_associated: 422,
  not_ready: 503,
};

export class RampError extends Error {
  constructor(
    readonly code: RampErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super(message);
    this.name = 'RampError';
  }

  get status(): number {
    return HTTP_STATUS[this.code];
  }
}
