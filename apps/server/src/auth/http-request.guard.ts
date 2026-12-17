import type { IncomingMessage } from 'node:http';
import { Injectable, UnsupportedMediaTypeException, type CanActivate, type ExecutionContext } from '@nestjs/common';

import { SessionService } from './session.service.js';

@Injectable()
export class HttpRequestGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const { headers, method } = context.switchToHttp().getRequest<IncomingMessage>();
    if (headers.origin !== undefined && headers.origin !== this.sessions.origin) return false;
    const type = headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (method === 'POST' && type && type !== 'application/json') {
      throw new UnsupportedMediaTypeException('Use application/json');
    }
    return true;
  }
}
