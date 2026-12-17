import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { SessionGuard, type AuthenticatedRequest } from '../auth/session.guard.js';
import { ContactsService } from './contacts.service.js';

@Controller('contacts')
@UseGuards(SessionGuard)
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.contacts.list(request.user.id);
  }

  @Get('requests')
  pending(@Req() request: AuthenticatedRequest) {
    return this.contacts.pending(request.user.id);
  }

  @Post('requests')
  send(@Req() request: AuthenticatedRequest, @Body('login') login: unknown) {
    return this.contacts.send(request.user, login);
  }

  @Post('requests/:id/accept')
  @HttpCode(204)
  accept(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.contacts.accept(request.user.id, id);
  }

  @Post('requests/:id/reject')
  @HttpCode(204)
  reject(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.contacts.reject(request.user.id, id);
  }

  @Delete(':userId')
  @HttpCode(204)
  remove(@Req() request: AuthenticatedRequest, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.contacts.remove(request.user.id, userId);
  }
}
