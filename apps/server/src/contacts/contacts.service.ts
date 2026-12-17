import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import type { User } from '../auth/auth.service.js';
import { normalizeLogin } from '../auth/login.js';
import { DatabaseService } from '../database/database.service.js';

interface ContactRequest {
  id: string;
  sender: User;
  recipient: User;
}

@Injectable()
export class ContactsService {
  constructor(private readonly database: DatabaseService) {}

  async list(userId: string): Promise<User[]> {
    const { rows } = await this.database.pool.query<User>(
      `SELECT u.id, u.login FROM veil.contacts c
       JOIN veil.users u ON u.id = CASE WHEN c.sender_id = $1 THEN c.recipient_id ELSE c.sender_id END
       WHERE c.status = 'accepted' AND $1 IN (c.sender_id, c.recipient_id)
       ORDER BY u.login`,
      [userId],
    );
    return rows;
  }

  async pending(userId: string): Promise<ContactRequest[]> {
    const { rows } = await this.database.pool.query<ContactRequest>(
      `SELECT c.id,
              json_build_object('id', s.id, 'login', s.login) AS sender,
              json_build_object('id', r.id, 'login', r.login) AS recipient
       FROM veil.contacts c
       JOIN veil.users s ON s.id = c.sender_id
       JOIN veil.users r ON r.id = c.recipient_id
       WHERE c.status = 'pending' AND $1 IN (c.sender_id, c.recipient_id)
       ORDER BY c.created_at, c.id`,
      [userId],
    );
    return rows;
  }

  async send(sender: User, value: unknown): Promise<ContactRequest> {
    if (typeof value !== 'string') throw new BadRequestException('Recipient login is required');
    const login = normalizeLogin(value);
    if (sender.login === login) throw new BadRequestException('Cannot add yourself');

    const { rows } = await this.database.pool.query<{ recipient_id: string; request_id: string | null }>(
      `WITH sent AS (
         INSERT INTO veil.contacts (sender_id, recipient_id)
         SELECT $1, id FROM veil.users WHERE login = $2
         ON CONFLICT DO NOTHING
         RETURNING id
       )
       SELECT id AS recipient_id, (SELECT id FROM sent) AS request_id FROM veil.users WHERE login = $2`,
      [sender.id, login],
    );
    const result = rows[0];
    if (!result) throw new NotFoundException('Recipient not found');
    if (!result.request_id) throw new ConflictException('Contact or request already exists');
    return { id: result.request_id, sender, recipient: { id: result.recipient_id, login } };
  }

  async accept(userId: string, requestId: string): Promise<void> {
    const { rowCount } = await this.database.pool.query(
      `UPDATE veil.contacts SET status = 'accepted'
       WHERE id = $1 AND recipient_id = $2 AND status = 'pending'`,
      [requestId, userId],
    );
    if (!rowCount) throw new NotFoundException('Pending contact request not found');
  }

  async reject(userId: string, requestId: string): Promise<void> {
    const { rowCount } = await this.database.pool.query(
      `DELETE FROM veil.contacts WHERE id = $1 AND recipient_id = $2 AND status = 'pending'`,
      [requestId, userId],
    );
    if (!rowCount) throw new NotFoundException('Pending contact request not found');
  }

  async remove(userId: string, contactId: string): Promise<void> {
    const { rowCount } = await this.database.pool.query(
      `DELETE FROM veil.contacts WHERE status = 'accepted'
       AND ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))`,
      [userId, contactId],
    );
    if (!rowCount) throw new NotFoundException('Contact not found');
  }
}
