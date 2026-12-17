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
