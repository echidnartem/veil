import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

const windowMs = 60_000;

@Injectable()
export class AuthRateLimiter {
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();

  check(ip: string, login: string): void {
    const now = Date.now();
    // Fixed windows expire in insertion order. No background timer is needed.
    for (const [key, window] of this.attempts) {
      if (window.resetAt > now) break;
      this.attempts.delete(key);
    }
    this.consume(`ip:${ip}`, 30, now);
    this.consume(`login:${login}`, 10, now);
  }

  private consume(key: string, limit: number, now: number): void {
    const window = this.attempts.get(key);
    if (!window) {
      this.attempts.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (window.count >= limit) {
      throw new HttpException('Too many authentication attempts', HttpStatus.TOO_MANY_REQUESTS);
    }
    window.count++;
  }
}
