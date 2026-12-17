import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { SessionGuard, type AuthenticatedRequest } from '../auth/session.guard.js';
import { parseChatSettings } from './chat-settings.js';
import { ChatsService } from './chats.service.js';

@Controller('chats')
@UseGuards(SessionGuard)
export class ChatsController {
  constructor(private readonly chats: ChatsService) {}

  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.chats.create(request.user.id, contactId.toLowerCase(), parseChatSettings(body));
  }

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.chats.listOpen(request.user.id);
  }

  @Get(':id')
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.chats.getForParticipant(id, request.user.id);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.chats.close(id, request.user.id);
  }
}
