import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../dist/app.module.js';
import { databaseUrl, serverHost, serverPort } from '../dist/config.js';
import { DatabaseService } from '../dist/database/database.service.js';
import { startPostgres } from './postgres.mjs';

test('server configuration validates the database URL and HTTP port', () => {
  const url = 'postgresql://localhost:5432/veil';
  assert.equal(databaseUrl(url), url);
  for (const invalid of ['', 'localhost', 'http://localhost/veil', 'postgres://localhost/']) {
    assert.throws(() => databaseUrl(invalid), /DATABASE_URL/);
  }
  assert.equal(serverPort('3000'), 3000);
  for (const invalid of ['', '0', '-1', '1.5', '1e3', '65536']) {
    assert.throws(() => serverPort(invalid), /PORT/);
  }
});

test('blank hosts use loopback and explicit bind addresses are preserved', () => {
  assert.equal(serverHost(''), '127.0.0.1');
  assert.equal(serverHost('  '), '127.0.0.1');
  assert.equal(serverHost(' 0.0.0.0 '), '0.0.0.0');
});

test('a fresh PostgreSQL database migrates once and health reflects connectivity', async (t) => {
  const postgres = await startPostgres(t);
  const originalUrl = process.env.DATABASE_URL;
  t.after(() => {
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });
  process.env.DATABASE_URL = postgres.url;
  const env = { ...process.env, PGSSLMODE: 'require', PGSSLNEGOTIATION: 'direct' };
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, ['dist/migrate.js'], { env, windowsHide: true });
  }

  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, '127.0.0.1');
    const { pool } = app.get(DatabaseService);
    const { rows } = await pool.query(`
      SELECT to_regnamespace('veil')::text AS schema, count(*)::int AS migrations
      FROM public.veil_migrations
    `);
    const migrations = readdirSync('migrations').filter((name) => name.endsWith('.sql'));
    assert.deepEqual(rows, [{ schema: 'veil', migrations: migrations.length }]);

    const endpoint = new URL('/health', await app.getUrl());
    const up = await fetch(endpoint);
    assert.equal(up.status, 200);
    assert.deepEqual(await up.json(), { status: 'ok', database: 'up' });

    postgres.stop();
    const down = await fetch(endpoint);
    assert.equal(down.status, 503);
    assert.deepEqual(await down.json(), { status: 'error', database: 'down' });
  } finally {
    await app.close();
  }
});
