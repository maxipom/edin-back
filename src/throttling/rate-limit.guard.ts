import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** Same shape as the other error answers: the front end reads `code`. */
export class RateLimitedError extends HttpException {
  constructor() {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: 'RATE_LIMITED',
        message: 'Too many requests',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * ThrottlerGuard from @nestjs/throttler, answering 429 { code: "RATE_LIMITED" }.
 * It also sends the Retry-After header with the seconds left.
 */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  protected override throwThrottlingException(): Promise<void> {
    throw new RateLimitedError();
  }
}
