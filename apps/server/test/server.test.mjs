import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';

import { AuthRateLimiter } from '../dist/auth/auth-rate-limiter.js';
import { FragmentBroker } from '../dist/chats/fragment-broker.js';
import { databaseUrl, rabbitmqUrl, serverHost, serverPort, webOrigin } from '../dist/config.js';
import { DatabaseService } from '../dist/database/database.service.js';
import { withServer } from './app.mjs';
import { testAuthentication } from './auth.mjs';
import { testMessaging } from './messaging.mjs';
import { migrate, startPostgres } from './postgres.mjs';
import { startRabbit, testBroker } from './rabbitmq.mjs';

test('RabbitMQ requires a broker host and an AMQP URL', () => {
  for (const url of ['amqp://127.0.0.1:5673', 'amqps://broker/veil']) assert.equal(rabbitmqUrl(url), url);
  for (const invalid of ['', 'amqp:///', 'https://broker']) assert.throws(() => rabbitmqUrl(invalid), /RABBITMQ_URL/);
});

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

test('authentication requires an exact web origin and HTTPS outside loopback', () => {
  assert.equal(webOrigin('http://localhost:3000', '127.0.0.1'), 'http://localhost:3000');
  assert.equal(webOrigin('https://veil.example', '0.0.0.0'), 'https://veil.example');
  assert.throws(() => webOrigin('http://localhost:3000', '0.0.0.0'), /HTTPS/);
  for (const origin of ['https://veil.example/path', 'http://veil.example', 'null', '*']) {
    assert.throws(() => webOrigin(origin, '127.0.0.1'), /WEB_ORIGIN/);
  }
});

test('the default web origin omits the standard HTTP port', (t) => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...original, HOST: '127.0.0.1', PORT: '80' };
  delete process.env.WEB_ORIGIN;
  assert.equal(webOrigin(), 'http://127.0.0.1');
  process.env.PORT = '3000';
  assert.equal(webOrigin(), 'http://127.0.0.1:3000');
});

test('authentication limits are independent per IP and login and reset after one minute', (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const limiter = new AuthRateLimiter();
  const limited = (error) => error.getStatus() === 429;
  for (let i = 0; i < 30; i++) limiter.check('192.0.2.1', `user${i}`);
  assert.throws(() => limiter.check('192.0.2.1', 'another'), limited);

  now = 1000;
  for (let i = 0; i < 10; i++) limiter.check(`192.0.2.${i + 2}`, 'shared');
  assert.throws(() => limiter.check('192.0.2.12', 'shared'), limited);
  now = 60_000;
  limiter.check('192.0.2.1', 'another');
  assert.throws(() => limiter.check('192.0.2.1', 'shared'), limited);
  now = 61_000;
  limiter.check('192.0.2.1', 'shared');
});

test('server integration with PostgreSQL and RabbitMQ', async (t) => {
  const postgres = await startPostgres(t);
  const broker = await startRabbit(t);
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = {
    ...originalEnv,
    DATABASE_URL: postgres.url,
    RABBITMQ_URL: broker,
    WEB_ORIGIN: 'https://veil.example',
  };
  const env = { ...process.env, PGSSLMODE: 'require', PGSSLNEGOTIATION: 'direct' };
  migrate(env);
  migrate(env);

  await withServer(async (baseUrl, app) => {
    const { pool } = app.get(DatabaseService);
    const { rows } = await pool.query(`
      SELECT to_regnamespace('veil')::text AS schema, count(*)::int AS migrations
      FROM public.veil_migrations
    `);
    const migrations = readdirSync('migrations').filter((name) => name.endsWith('.sql'));
    assert.deepEqual(rows, [{ schema: 'veil', migrations: migrations.length }]);

    await testAuthentication(t, baseUrl, pool, app.get(AuthRateLimiter));
  });

  // Start with a fresh rate limiter while keeping the migrated database.
  await withServer(async (baseUrl, app) => {
    const endpoint = new URL('/health', baseUrl);
    const up = await fetch(endpoint);
    assert.equal(up.status, 200);
    assert.deepEqual(await up.json(), { status: 'ok', database: 'up' });

    await testMessaging(t, baseUrl, app.get(DatabaseService).pool);
    await testBroker(t, app.get(FragmentBroker));

    postgres.stop();
    const down = await fetch(endpoint);
    assert.equal(down.status, 503);
    assert.deepEqual(await down.json(), { status: 'error', database: 'down' });
  });
});
