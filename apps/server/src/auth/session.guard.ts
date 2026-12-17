import type { IncomingMessage } from 'node:http';
import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';

import type { User } from './auth.service.js';
import { SessionService } from './session.service.js';

export interface AuthenticatedRequest extends IncomingMessage {
  user: User;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = await this.sessions.currentUser(request.headers.cookie);
    if (!user) throw new UnauthorizedException();
    request.user = user;
    return true;
  }
}
