import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { AuthRateLimiter } from './auth-rate-limiter.js';
import { hashPassword, verifyPassword } from './password.js';

export interface User {
  id: string;
  login: string;
}

function credentials(body: unknown) {
  if (!body || typeof body !== 'object' || !('login' in body) || !('password' in body)
    || typeof body.login !== 'string' || typeof body.password !== 'string') {
    throw new BadRequestException('Login and password are required');
  }
  const login = body.login.trim().toLowerCase().normalize('NFC');
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,31}$/u.test(login)) {
    throw new BadRequestException('Invalid login');
  }
  const password = body.password;
  if (!password || [...password].length > 128 || /[\uD800-\uDFFF]/u.test(password)) {
    throw new BadRequestException('Invalid password');
  }
  return { login, password };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly database: DatabaseService,
    private readonly limiter: AuthRateLimiter,
  ) {}

  async register(body: unknown, ip: string): Promise<User> {
    const { login, password } = credentials(body);
    if ([...password].length < 15) {
      throw new BadRequestException('Password must contain at least 15 characters');
    }
    this.limiter.check(ip, login);
    const { rows } = await this.database.pool.query<User>(
      `INSERT INTO veil.users (login, password_hash) VALUES ($1, $2)
       ON CONFLICT (login) DO NOTHING
       RETURNING id, login`,
      [login, await hashPassword(password)],
    );
    if (!rows[0]) throw new ConflictException('Login already taken');
    return rows[0];
  }

  async authenticate(body: unknown, ip: string): Promise<User> {
    const { login, password } = credentials(body);
    this.limiter.check(ip, login);
    const { rows } = await this.database.pool.query<User & { password_hash: string }>(
      'SELECT id, login, password_hash FROM veil.users WHERE login = $1', [login],
    );
    const user = rows[0];
    const matches = await verifyPassword(password, user?.password_hash);
    if (!user || !matches) throw new UnauthorizedException('Invalid login or password');
    return { id: user.id, login: user.login };
  }
}
