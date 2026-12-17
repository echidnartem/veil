export function databaseUrl(value = process.env.DATABASE_URL): string {
  if (!value) throw new Error('DATABASE_URL is required');
  const url = URL.parse(value);
  if (
    !url || !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname || url.pathname.length < 2
  ) {
    throw new Error('DATABASE_URL must specify a PostgreSQL host and database');
  }
  return value;
}

export function databaseConfig() {
  return { connectionString: databaseUrl(), connectionTimeoutMillis: 3000 };
}

export function rabbitmqUrl(value = process.env.RABBITMQ_URL): string {
  const url = value && URL.parse(value);
  if (!url || !['amqp:', 'amqps:'].includes(url.protocol) || !url.hostname) {
    throw new Error('RABBITMQ_URL must specify an AMQP broker');
  }
  return value;
}

export function serverHost(value = process.env.HOST): string {
  return value?.trim() || '127.0.0.1';
}

export function serverPort(value = process.env.PORT ?? '3000'): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer from 1 to 65535');
  }
  return port;
}

export function webOrigin(
  value = process.env.WEB_ORIGIN ?? new URL(`http://127.0.0.1:${serverPort()}`).origin,
  host = serverHost(),
): string {
  const url = URL.parse(value);
  if (!url || url.origin !== value || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('WEB_ORIGIN must be an HTTP or HTTPS origin without a path');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'];
  if (url.protocol === 'http:' && (!loopback.includes(url.hostname) || !loopback.includes(host))) {
    throw new Error('WEB_ORIGIN requires HTTPS outside local development');
  }
  return url.origin;
}
