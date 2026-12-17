import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { ChatConnections } from './chat-connections.js';
import type { ChatSettings } from './chat-settings.js';

export interface Chat extends ChatSettings {
  id: string;
  creatorId: string;
  contactId: string;
  status: 'open' | 'closed';
}

const columns = 'id, creator_id AS "creatorId", contact_id AS "contactId", cipher, mode, padding, status';

@Injectable()
export class ChatsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly connections: ChatConnections,
  ) {}

  async create(creatorId: string, contactId: string, settings: ChatSettings): Promise<Chat> {
    if (creatorId === contactId) throw new BadRequestException('Cannot start a chat with yourself');

    // Lock the accepted relationship until the insert commits, even during concurrent removal.
    const { rows } = await this.database.pool.query<Chat>(
      `INSERT INTO veil.chats (creator_id, contact_id, cipher, mode, padding)
       SELECT $1, $2, $3, $4, $5 FROM veil.contacts
       WHERE status = 'accepted' AND (
         (sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1)
       )
       FOR SHARE
       RETURNING ${columns}`,
      [creatorId, contactId, settings.cipher, settings.mode, settings.padding],
    );
    if (!rows[0]) throw new ForbiddenException('An accepted contact is required');
    return rows[0];
  }

  async listOpen(userId: string): Promise<Chat[]> {
    const { rows } = await this.database.pool.query<Chat>(
      `SELECT ${columns} FROM veil.chats
       WHERE status = 'open' AND $1 IN (creator_id, contact_id)
       ORDER BY created_at DESC, id`,
      [userId],
    );
    return rows;
  }

  async getForParticipant(chatId: string, userId: string): Promise<Chat> {
    const { rows } = await this.database.pool.query<Chat>(
      `SELECT ${columns} FROM veil.chats WHERE id = $1 AND $2 IN (creator_id, contact_id)`,
      [chatId, userId],
    );
    if (!rows[0]) throw new NotFoundException('Chat not found');
    return rows[0];
  }

  async close(chatId: string, userId: string): Promise<Chat> {
    const { rows } = await this.database.pool.query<Chat>(
      `UPDATE veil.chats SET status = 'closed'
       WHERE id = $1 AND $2 IN (creator_id, contact_id)
       RETURNING ${columns}`,
      [chatId, userId],
    );
    const chat = rows[0];
    if (!chat) throw new NotFoundException('Chat not found');
    this.connections.closeChat(chat.id);
    return chat;
  }
}
