import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Injectable,
  Ip,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';

import { AuthService } from './auth.service.js';
import { SessionGuard, type AuthenticatedRequest } from './session.guard.js';
import { SessionService } from './session.service.js';

@Injectable()
class AuthRequestGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  canActivate(context: ExecutionContext): boolean {
    const { headers, method } = context.switchToHttp().getRequest<IncomingMessage>();
    if (headers.origin !== undefined && headers.origin !== this.sessions.origin) return false;
    const type = headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (method === 'POST' && type && type !== 'application/json') {
      throw new UnsupportedMediaTypeException('Use application/json');
    }
    return true;
  }
}

@Controller('auth')
@UseGuards(AuthRequestGuard)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Post('register')
  register(@Body() body: unknown, @Ip() ip: string) {
    return this.auth.register(body, ip);
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: unknown,
    @Ip() ip: string,
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const user = await this.auth.authenticate(body, ip);
    response.setHeader('Set-Cookie', await this.sessions.create(user.id, cookie));
    return user;
  }

  @Get('me')
  @UseGuards(SessionGuard)
  @Header('Cache-Control', 'no-store')
  me(@Req() request: AuthenticatedRequest) {
    return request.user;
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    response.setHeader('Set-Cookie', await this.sessions.revoke(cookie));
  }
}
