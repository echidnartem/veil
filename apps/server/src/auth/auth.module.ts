import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { DatabaseModule } from '../database/database.module.js';
import { AuthRateLimiter } from './auth-rate-limiter.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { HttpRequestGuard } from './http-request.guard.js';
import { SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthRateLimiter,
    SessionService,
    SessionGuard,
    { provide: APP_GUARD, useClass: HttpRequestGuard },
  ],
  exports: [SessionService, SessionGuard],
})
export class AuthModule {}
