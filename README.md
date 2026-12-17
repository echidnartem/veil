# Veil

Veil is an experimental project for one-to-one encrypted messaging. Its design pairs a browser client with a NestJS server for chat coordination and asynchronous ciphertext delivery. Its cryptographic core is designed around in-project RC5, RC6, and Diffie–Hellman implementations.

See the [Software Requirements Specification](docs/requirements.md) for technical requirements and open design questions, and the [Software Architecture](docs/architecture.md) for the current system design.

## Development

Use Node.js 22.13 or later and the pnpm version pinned in `package.json`. Run `pnpm install` from the repository root.

### Run Veil locally

Copy [`apps/server/.env.example`](apps/server/.env.example) to `apps/server/.env`. If you already have a local configuration, add `RABBITMQ_URL=amqp://veil:veil@127.0.0.1:5673` for the [Compose broker](compose.yaml). Run these commands from the repository root with Docker running.

```sh
docker compose up -d --wait postgres rabbitmq
pnpm --filter @veil/server db:migrate
pnpm start
```

`pnpm start` builds the crypto package, the React client, and the NestJS server, then serves the app at [http://127.0.0.1:3000](http://127.0.0.1:3000). Use `pnpm build` to build all three without starting the server.

1. Open Veil in two separate browser profiles, or use a regular window and a private window. Register and sign in with a different login in each.
2. In **Contacts**, send a request by login. Accept it in the other window.
3. Create a chat with the contact and open it in both windows. Each tab joins one chat at a time. Once the status reads **Encrypted**, send text or attach a file.

The client accepts up to 64 KiB of UTF-8 text or one file up to 256 MiB per message. Cancel a transfer from the progress bar and resend it from the beginning. [Local history](docs/architecture.md#45-local-message-history) stays in IndexedDB **without encryption**, including attachments. Signing out leaves it in the browser profile. Clearing site data removes it.

### Development servers

For live UI updates, set `WEB_ORIGIN=http://127.0.0.1:5173` in `apps/server/.env`. Run `pnpm --filter @veil/crypto build` once, then start `pnpm --filter @veil/server start` and `pnpm --filter @veil/client dev` in separate terminals. Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Vite proxies REST and WebSocket requests to `127.0.0.1:3000`. Restore the original `WEB_ORIGIN` and restart NestJS to use the built client again. Each origin has its own history.

### Services

To use existing services, set `DATABASE_URL` to a dedicated PostgreSQL database and `RABBITMQ_URL` to an AMQP or AMQPS URL. Start only the services you need from Compose. The migration role needs permission to create schemas and tables. The broker account must be able to declare, publish to, and consume from temporary queues. The example credentials are for local development only.

The server connects to PostgreSQL and RabbitMQ before listening on `HOST` and `PORT` (default `127.0.0.1:3000`). [GET /health](http://127.0.0.1:3000/health) checks database availability. Use Ctrl+C to stop the server and `docker compose stop postgres rabbitmq` to stop the local services.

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

### Contacts and chats

All endpoints below require the session cookie. Send request bodies as JSON.

| Endpoint | Success |
| --- | --- |
| `POST /contacts/requests` with `{ login }` | 201 with `{ id, sender, recipient }` |
| `GET /contacts/requests` | 200 with incoming and outgoing pending requests |
| `POST /contacts/requests/:id/accept` or `POST /contacts/requests/:id/reject` | 204 for the recipient |
| `GET /contacts` | 200 with accepted contacts as `{ id, login }` |
| `DELETE /contacts/:userId` | 204 after removing the contact for both users |
| `POST /chats` with `{ contactId, cipher, mode, padding? }` | 201 with the new chat |
| `GET /chats` | 200 with the signed-in user's open chats |
| `GET /chats/:id` | 200 with chat details for either participant, even after closure |
| `POST /chats/:id/close` | 200 with the permanently closed chat |

Use the user ID from `GET /contacts` as `contactId`. For either `rc5` or `rc6`, follow the [mode and padding rules](docs/cryptography.md#7-mode-and-padding-compatibility). Select `zeros`, `ansi-x923`, `pkcs7`, or `iso10126` for `ecb`, `cbc`, and `pcbc`. Omit `padding` for `cfb`, `ofb`, `ctr`, and `random-delta`. The server returns `padding: null` for those modes.

Connect to [`/ws/chats/:id`](docs/architecture.md#44-chat-connections) for presence, key exchange, and disconnect events. Call `bindChatSession(socket, chat, userId, onKeyChange)` before the socket opens. Once both participants connect, each client derives a [16-byte chat key](docs/cryptography.md#10-chat-session-keys). The callback receives the key or `null` when the exchange ends. Stop using the key on disconnect. Rejoining starts a new exchange.

### Encrypted transfers

Bind `bindCiphertextTransfer(socket, chat, userId, handlers)` to the same WebSocket before it opens. Once a chat key is available, encrypt locally and call `send(ciphertext, iv, options)` with a `Blob` and the original IV bytes (`null` for ECB). The receiving client gets the assembled ciphertext and IV through `handlers.onReceive`. Decrypt locally with the current chat key.

The [transfer protocol](docs/architecture.md#42-encrypted-message-transfer) sends 48 KiB fragments through RabbitMQ. Each acknowledgment confirms receipt of ciphertext. Use `options.signal` to stop sending or `cancelIncoming()` to stop receiving. A reconnect requires a new transfer with fresh encryption. The messenger finishes decrypting fully received messages even if the sender leaves.

The client trusts the server to relay public values faithfully. Independent peer authentication and message integrity remain open in [OQ-016](docs/requirements.md#oq-016).

### Tests

The server and browser suites start a temporary PostgreSQL instance and a disposable `rabbitmq:4-alpine` container on loopback. Run Docker or set `TEST_RABBITMQ_URL` to a dedicated test broker. The suites create exclusive queues and clean up their temporary services. They do not need the Compose stack.

Install PostgreSQL locally and put `initdb` and `pg_ctl` on `PATH` or set `PG_BIN` to their directory. On Windows the suite also checks the standard PostgreSQL installation directory.

```sh
pnpm test
```

The root command runs the crypto and server tests with Node.js's built-in `node:test` runner, checks the crypto package's TypeScript API contract, and type-checks the browser client.

Run `pnpm test:browser` separately. The tests use Playwright's Chromium or a local Google Chrome installation. If neither is available, run `pnpm --filter @veil/client exec playwright install chromium` first.

The browser suite covers [file processing in Web Workers](docs/cryptography.md#9-file-processing-in-web-workers), [chat key exchange](docs/architecture.md#41-session-key-establishment), and encrypted transfers. The end-to-end test runs the React app in two isolated browser sessions. It exercises sign-in, contact requests, chat creation, two-way messaging, image previews, file cancellation and retry, and history after reloading or switching accounts.
