import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';

import { databaseConfig } from '../config.js';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool = new Pool({
    ...databaseConfig(),
    query_timeout: 5000,
  });

  constructor() {
    this.pool.on('error', () => this.logger.warn('Idle PostgreSQL connection lost'));
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
