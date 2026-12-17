import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function postgresBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  if (process.platform === 'win32') {
    const base = join(process.env.ProgramFiles, 'PostgreSQL');
    if (existsSync(base)) {
      const version = readdirSync(base)
        .filter((name) => existsSync(join(base, name, 'bin', 'initdb.exe')))
        .sort((a, b) => Number(b) - Number(a))[0];
      if (version) return join(base, version, 'bin');
    }
  }
  return ''; // Look up PostgreSQL in PATH.
}

export async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

export function migrate(env = process.env) {
  const script = fileURLToPath(new URL('../dist/migrate.js', import.meta.url));
  execFileSync(process.execPath, [script], { env, windowsHide: true });
}

export async function startPostgres(t) {
  const bin = postgresBin();
  const port = await freePort();
  const password = randomBytes(24).toString('hex');
  const tmp = fileURLToPath(new URL('../tmp/', import.meta.url));
  mkdirSync(tmp, { recursive: true });
  const root = mkdtempSync(join(tmp, 'postgres-'));
  const data = join(root, 'data');
  const pwfile = join(root, 'password');

  function run(command, ...args) {
    // A PostgreSQL child can keep pg_ctl's output pipes open on Windows.
    execFileSync(join(bin, command), args, {
      windowsHide: true,
      timeout: 60000,
      stdio: command === 'pg_ctl' ? 'ignore' : 'pipe',
    });
  }

  function stop() {
    if (!existsSync(join(data, 'postmaster.pid'))) return;
    run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
  }

  t.after(() => {
    stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  writeFileSync(pwfile, password, { mode: 0o600 });
  run('initdb', '-D', data, '-U', 'veil', '-A', 'scram-sha-256', '--pwfile', pwfile,
    '--locale=C', '--encoding=UTF8', '--no-sync');
  rmSync(pwfile);
  run('pg_ctl', '-D', data, '-l', join(root, 'postgres.log'), '-w',
    '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`, 'start');
  // The temporary cluster has no TLS, regardless of the caller's PostgreSQL settings.
  const url = `postgresql://veil:${password}@127.0.0.1:${port}/postgres`;
  return { url: `${url}?sslmode=disable&sslnegotiation=postgres`, stop };
}
