import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Injectable } from '@nestjs/common';
import { parseCookie, stringifySetCookie } from 'cookie';

import { webOrigin } from '../config.js';
import { DatabaseService } from '../database/database.service.js';
import type { User } from './auth.service.js';

const cookieName = 'veil_session';
const lifetimeSeconds = 8 * 60 * 60;

function digest(token: string) {
  return createHash('sha256').update(token).digest();
}

function sessionHash(cookieHeader?: string) {
  const token = parseCookie(cookieHeader ?? '')[cookieName];
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token) : null;
}

@Injectable()
export class SessionService {
  readonly origin = webOrigin();

  constructor(private readonly database: DatabaseService) {}

  private cookie(token: string): string {
    return stringifySetCookie(cookieName, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.origin.startsWith('https:'),
      path: '/',
      maxAge: token ? lifetimeSeconds : 0,
    });
  }

  async create(userId: string, cookieHeader?: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    // Release expired rotation markers before checking uniqueness.
    await this.database.pool.query('DELETE FROM veil.sessions WHERE expires_at <= now()');

    // Only one request can replace a token. Independent sign-ins have a NULL predecessor.
    const { rowCount } = await this.database.pool.query(
      `WITH removed AS (
         DELETE FROM veil.sessions WHERE token_hash = $1
       )
       INSERT INTO veil.sessions (user_id, token_hash, expires_at, rotated_from)
       VALUES ($2, $3, now() + $4 * interval '1 second', $1)
       ON CONFLICT (rotated_from) DO NOTHING`,
      [sessionHash(cookieHeader), userId, digest(token), lifetimeSeconds],
    );
    if (rowCount === 0) throw new ConflictException('Session already replaced');
    return this.cookie(token);
  }

  async currentUser(cookieHeader?: string): Promise<User | undefined> {
    const hash = sessionHash(cookieHeader);
    if (!hash) return undefined;
    const { rows } = await this.database.pool.query<User>(
      `SELECT u.id, u.login FROM veil.sessions s
       JOIN veil.users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hash],
    );
    return rows[0];
  }

  async revoke(cookieHeader?: string): Promise<string> {
    const hash = sessionHash(cookieHeader);
    if (hash) await this.database.pool.query('DELETE FROM veil.sessions WHERE token_hash = $1', [hash]);
    return this.cookie('');
  }
}
