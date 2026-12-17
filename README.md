# Veil

Veil is an experimental project for one-to-one encrypted messaging. Its design pairs a browser client with a NestJS server for chat coordination and asynchronous ciphertext delivery. Its cryptographic core is designed around in-project RC5, RC6, and Diffie–Hellman implementations.

See the [Software Requirements Specification](docs/requirements.md) for technical requirements and open design questions, and the [Software Architecture](docs/architecture.md) for the current system design.

## Development

Use Node.js 22.13 or later and the pnpm version pinned in `package.json`. Run `pnpm install` from the repository root.

### Server

Copy [`apps/server/.env.example`](apps/server/.env.example) to `apps/server/.env`. For local development, the example matches the PostgreSQL 18 service in [`compose.yaml`](compose.yaml). Run these commands from the repository root with Docker running.

```sh
docker compose up -d --wait postgres
pnpm --filter @veil/server db:migrate
pnpm --filter @veil/server start
```

To use an existing PostgreSQL instance, set `DATABASE_URL` to a dedicated database and skip the Docker command. The migration role needs permission to create schemas and tables. The example credentials are for local development only.

The server checks PostgreSQL before listening on `HOST` and `PORT` (default `127.0.0.1:3000`). [GET /health](http://127.0.0.1:3000/health) runs a fresh query and returns HTTP 200 when PostgreSQL responds or 503 when it is unavailable. Use Ctrl+C to stop the server and `docker compose stop postgres` to stop the local database.

**Migrations.** Run `pnpm --filter @veil/server db:migrate` before starting the server on a new database and after adding migrations. The first migration creates the `veil` schema. The runner records applied files in `public.veil_migrations` and skips them on subsequent runs. Add new timestamped SQL files to [`apps/server/migrations`](apps/server/migrations) and leave applied migrations unchanged.

### Authentication

Send JSON with `login` and `password` to register or sign in. The server trims and lowercases logins and normalizes them to NFC. A login must start with a letter or number and contain 3–32 letters, numbers, dots, underscores, or hyphens. Registration accepts passwords of 15–128 Unicode code points and preserves whitespace.

| Endpoint | Success | Common errors |
| --- | --- | --- |
| `POST /auth/register` | 201 with `{ id, login }` | 400 for invalid fields, 409 for a duplicate login, 429 for too many attempts |
| `POST /auth/login` | 200 with `{ id, login }` and a session cookie | 401 for invalid credentials, 409 for a concurrent session replacement, 429 for too many attempts |
| `GET /auth/me` | 200 with the signed-in user | 401 for a missing, invalid, or expired session |
| `POST /auth/logout` | 204 and a cleared cookie | 403 for a foreign origin |

Registration and sign-in are separate steps. Use the same browser session for subsequent requests. The [session](docs/architecture.md#43-account-authentication) lasts eight hours. If two tabs replace the same session, one request returns 409 and leaves the cookie unchanged. After both requests finish, check `GET /auth/me` to see the current user. If the browser missed the new cookie and still gets 401, use `POST /auth/logout` to clear the stale cookie before signing in again.

Registration and sign-in share limits of 30 attempts per IP address and 10 per normalized login in one-minute windows. Both successful and failed attempts count after input validation. Each server process keeps its own counters. Behind a reverse proxy, the server sees the proxy address by default, so clients of that proxy share the IP limit.

Serve the UI and API on the same origin or proxy API requests through the UI server. When a browser supplies an `Origin` header, it must match `WEB_ORIGIN` exactly. This defaults to `http://127.0.0.1` with the configured server port. HTTP is allowed only when both `HOST` and the web origin use loopback. For other deployments, serve the application over HTTPS and set `WEB_ORIGIN` to its public HTTPS origin.

### Tests

The server smoke test starts an isolated PostgreSQL instance on a free local port and removes it afterwards. Install PostgreSQL locally and put `initdb` and `pg_ctl` on `PATH` or set `PG_BIN` to their directory. On Windows the test also checks the standard PostgreSQL installation directory. The test runs independently of Compose and the development database.

```sh
pnpm test
```

The root command runs the crypto and server tests with Node.js's built-in `node:test` runner, checks the crypto package's TypeScript API contract, and type-checks the browser client.

Run `pnpm test:browser` separately to test [file processing in Web Workers](docs/cryptography.md#9-file-processing-in-web-workers). The tests use Playwright's Chromium or a local Google Chrome installation. If neither is available, run `pnpm --filter @veil/client exec playwright install chromium` first.
