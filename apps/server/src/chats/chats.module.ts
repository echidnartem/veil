import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ChatConnections } from './chat-connections.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatsController } from './chats.controller.js';
import { ChatsService } from './chats.service.js';
import { FragmentBroker } from './fragment-broker.js';
import { FragmentTransfers } from './fragment-transfers.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [ChatsController],
  providers: [ChatsService, ChatConnections, ChatGateway, FragmentBroker, FragmentTransfers],
  exports: [ChatsService],
})
export class ChatsModule {}
