# Veil — Software Architecture

**Version:** 0.1  
**Status:** Draft

## Contents

1. [Overview](#1-overview)
2. [System Architecture](#2-system-architecture)
3. [Component Responsibilities](#3-component-responsibilities)
4. [Communication & Data Flow](#4-communication--data-flow)
5. [Key Architectural Decisions](#5-key-architectural-decisions)
6. [Constraints & Security Boundaries](#6-constraints--security-boundaries)

## 1. Overview

Veil is a client–server messenger for two-party encrypted communication. A browser client handles the user interface, cryptographic operations, and local message history. A modular monolithic backend coordinates users, chats, key-exchange messages, and asynchronous delivery of ciphertext fragments without needing message plaintext or client session secrets.

The initial design uses React, TypeScript, and Vite for the client; Node.js, NestJS, and TypeScript for the backend; RabbitMQ for asynchronous delivery; PostgreSQL for server-side metadata; and IndexedDB for local history. An independent TypeScript package contains the cryptographic core. The repository is a pnpm workspace monorepo. The backend uses layered modules and selected Clean/Hexagonal principles at dependency boundaries.

## 2. System Architecture

```mermaid
flowchart LR
    subgraph CA["Web Client A"]
        A["React UI"] <--> AC["Client crypto / Web Workers"]
        A <--> AI[(IndexedDB)]
    end
    subgraph CB["Web Client B"]
        B["React UI"] <--> BC["Client crypto / Web Workers"]
        B <--> BI[(IndexedDB)]
    end
    A <-->|"REST / WebSocket"| S["Backend Server / Node.js / NestJS"]
    B <-->|"REST / WebSocket"| S
    S <-->|"server-side producer / consumer"| Q[(RabbitMQ)]
    S <-->|"accounts, contacts, chat metadata"| P[(PostgreSQL)]
```

Only the backend connects to RabbitMQ. NestJS serves the built client from `apps/client/dist/web` at `http://127.0.0.1:3000` by default. For development, Vite can serve the client at `http://127.0.0.1:5173` and proxy REST and WebSocket traffic to NestJS. Set `WEB_ORIGIN` to the origin the browser uses.

## 3. Component Responsibilities

| Component | Responsibility |
| --- | --- |
| Web Client | Presents authentication, contacts, chats, and transfer progress; coordinates local encryption, decryption, and history. |
| Backend Server | Exposes REST and WebSocket interfaces; manages accounts, contacts, and chat state; relays public key-exchange values and ciphertext fragments; runs the broker producer and consumer. It does not need plaintext or client session secrets. |
| Cryptographic Core | Independent TypeScript package for the in-project RC5, RC6, Diffie–Hellman, and required cipher operations. It has no dependency on React, NestJS, or persistence products. |
| RabbitMQ | Carries ciphertext fragments between server-side producer and consumer. |
| PostgreSQL | Stores server-side account, contact, and chat metadata, including password hashes where required; it is not the client message-history store. |
| IndexedDB | Stores each client's sent and received message history locally. |
| Web Workers | Run suitable client-side cryptographic or transfer work away from the UI thread where practical. |

Within the modular monolith, account, contact, chat, key-exchange coordination, and delivery responsibilities can remain separate modules. Domain and application logic should depend on interfaces where external services or storage are involved; adapters connect those interfaces to NestJS, RabbitMQ, and PostgreSQL. Exact package boundaries remain implementation decisions.

The pnpm workspace groups deployable applications under `apps/` and independent libraries under `packages/`. The browser client follows Feature-Sliced Design.

```text
veil/
├── apps/
│   ├── client/src/
│   │   ├── app/                   # React entry point and account session
│   │   ├── pages/                 # Authentication and messenger screens
│   │   ├── widgets/conversation/  # Chat connection and message processing
│   │   ├── features/              # Key exchange, file encryption, and transfers
│   │   ├── entities/message/      # Message types and IndexedDB history
│   │   └── shared/                # REST client and UI components
│   └── server/                    # NestJS backend
├── packages/
│   └── crypto/                    # TypeScript cryptographic core and its tests
├── docs/
│   └── decisions/                 # Architecture decision records
├── package.json
└── pnpm-workspace.yaml
```

The browser client depends on `packages/crypto`. Web Worker entry points and IndexedDB access belong in `apps/client`. The crypto package has no application dependencies and can be tested independently. The server coordinates key exchange and delivers ciphertext without importing the crypto package.

## 4. Communication & Data Flow

### 4.1 Session Key Establishment

1. When both participants are [connected](#44-chat-connections), the server assigns a fresh UUIDv4 to the pair of sockets. Both clients receive this `exchangeId` in the presence event.
2. Each client's `bindChatSession` starts a fresh Diffie–Hellman exchange and sends `{"type":"key-exchange","exchangeId":"…","publicValue":"…"}`.
3. The server checks the exchange ID and public value format. It forwards one value per participant per exchange to the other socket, adding the sender's `userId` from the authenticated session.
4. Each client accepts the first value from the expected peer for the current exchange, validates it, and derives the [chat session key](cryptography.md#10-chat-session-keys) locally. The private exponents, shared secret, and derived key stay on the clients ([REQ-020](requirements.md#req-020), [REQ-021](requirements.md#req-021)).

The key lives in memory for that pair of connections. If either participant leaves or disconnects, the remaining client clears its key on the next presence event. The client also clears local state on socket closure, socket error, or disposal of the binding. Rejoining starts a new exchange. Clients ignore stale values and discard any key derived after its exchange ends.

### 4.2 Encrypted Message Transfer

The sender waits for a session key, encrypts the [message frame](cryptography.md#11-message-frames) locally, and splits the ciphertext into fragments. The server accepts transfers once both participants have sent their [public values](#41-session-key-establishment). Each direction allows one active transfer and one unacknowledged fragment at a time.

**Browser limits.** Text is limited to 64 KiB of UTF-8 and attachments to 256 MiB each. [Web Workers](cryptography.md#9-file-processing-in-web-workers) process 256 KiB chunks. The client collects output in a `Blob` before sending and assembles the full ciphertext before decryption. It decrypts one message at a time in arrival order. The incoming transfer and messages waiting for decryption share a limit of 256 MiB plus 4,124 bytes for framing and padding.

**Fragment format.** Each outgoing `fragment` command contains exactly these JSON fields.

| Field | Value |
| --- | --- |
| `type` | `"fragment"` |
| `exchangeId` | UUID of the current pair of connections |
| `transferId` | Positive safe integer, starting at 1 and increasing independently for each sender in each exchange |
| `index` | Consecutive fragment number starting at 0 |
| `totalBytes` | Ciphertext length before Base64 encoding, from 0 through 4,294,967,296 bytes (4 GiB) |
| `iv` | The same [encoded IV](cryptography.md#6-block-cipher-modes) on every fragment, or `null` for ECB |
| `data` | Canonical Base64 with padding as needed. Each fragment carries 49,152 ciphertext bytes. Only the last may be shorter. Empty ciphertext uses one fragment with `data` set to `""`. |

**Routing and delivery.** RabbitMQ assigns the server instance one exclusive, non-durable queue with a generated name and automatic deletion. Messages are non-persistent with a 20-second TTL. The producer uses publisher confirms and tracks up to 256 pending fragments. The consumer uses manual acknowledgments and a prefetch count of 64.

When a write fills the AMQP buffer, the broker adapter keeps that publication and declines new ones until the channel emits `drain`. A replacement channel starts with its own write state. Closing a channel ends outstanding deliveries and releases their local state.

1. The server adds the authenticated sender's `userId` and publishes the fragment as UTF-8 JSON. A random AMQP `messageId` identifies the destination socket through an in-memory lookup.
2. The consumer checks the ID and SHA-256 digest against the pending publication before forwarding the same JSON to that socket. The recipient assembles ciphertext in order and replies with `{"type":"fragment-ack","exchangeId":"…","transferId":1,"index":0}` for each accepted fragment.
3. The recipient's acknowledgment marks delivery ([REQ-028](requirements.md#req-028)). The server acknowledges the RabbitMQ delivery, releases the fragment, and forwards the same acknowledgment to the sender.

If the recipient is still deriving the key for this exchange, `bindCiphertextTransfer` holds the first fragment without acknowledging it. Cancellation or a change of exchange discards the waiting fragment. Once the key is ready, the client processes fragments in order and passes the complete ciphertext and IV to `onReceive` for local decryption. Acknowledgments cover receipt of ciphertext only.

**Progress.** Encryption and decryption count input bytes processed. During transfer, `onProgress` counts ciphertext bytes received by the recipient or acknowledged to the sender. While one message is decrypting, the next can arrive. The UI shows separate progress and cancellation controls for these operations. The final acknowledgment completes `send` before the last progress callback runs. Aborting from that callback cannot undo delivery.

**Retries.** The sender waits for acknowledgment before advancing. It retries the same fragment after 5 and 10 seconds and cancels after 15 seconds. The server reuses the pending publication and resends the fragment if it has already reached the consumer. The recipient acknowledges a duplicate without appending it again. A retry after acknowledgment receives only the acknowledgment. The server times out a pending fragment after 20 seconds.

Resending an unchanged draft starts a new transfer and encrypts the message again with a fresh IV where required. The client keeps the same message ID so a lost final acknowledgment cannot create a second copy in [local history](#45-local-message-history). Editing the draft or replacing the attachment starts a new message.

**Cancellation.** Either participant can send `{"type":"cancel-transfer","exchangeId":"…","transferId":1,"direction":"outgoing"}`. Both receive a `transfer-cancelled` event with `exchangeId`, `transferId`, `direction`, and `reason`. Direction is relative to each client (`outgoing` or `incoming`).

Cancellation discards the pending delivery and partial ciphertext for that direction. Leaving, closing the chat, or losing a session cancels transfers in both directions. Transfers cannot resume. After reconnecting, encrypt the message again with the new key and a fresh IV where applicable.

If the sender leaves, the recipient finishes decrypting messages already received in full. Each queued message holds a private copy of its exchange key in memory. The recipient overwrites that copy when handing the message to the workers. Leaving the chat locally or closing the socket stops the workers and clears any queued copies.

For a server cancellation, `send` rejects with `AbortError` for `cancelled`, `TimeoutError` for `timeout`, and `NetworkError` for `unavailable`.

### 4.3 Account Authentication

The browser checks `GET /auth/me` on startup and after another tab signals an account change through `BroadcastChannel`. Signing in or out switches the current view and tells other tabs to refresh their session.

PostgreSQL enforces unique logins in `veil.users`. Registration uses the asynchronous Node.js scrypt implementation with a fresh 16-byte salt, a 32-byte output, and the [OWASP scrypt parameters](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt) selected in [OQ-009](requirements.md#oq-009). The stored record contains the algorithm, cost parameters, salt, and hash. Verification compares the derived bytes with `timingSafeEqual`.

Registration and sign-in share an in-memory rate limiter per server process. It checks the IP address and normalized login before a database query or scrypt operation. The [request limits](../README.md#authentication) leave session lookup and sign-out available.

Sign-in generates a random 32-byte token. The browser receives it in a host-only `veil_session` cookie with `HttpOnly`, `SameSite=Strict`, and `Path=/`. HTTPS origins also use `Secure`. The server stores the token's SHA-256 digest, user ID, and timestamps in `veil.sessions`. Account sessions are independent of the keys used to encrypt chat messages.

Protected REST endpoints resolve the cookie through `SessionService.currentUser`. Every lookup checks the eight-hour deadline in PostgreSQL. Activity does not extend it. Sign-in replaces the presented session and clears expired rows. The unique `rotated_from` column holds the previous token's digest so only one concurrent request can replace it. A conflicting request returns 409 without setting a cookie. Independent sign-ins use NULL and can coexist. Sign-out deletes the current session and clears the cookie. Other devices stay signed in.

### 4.4 Chat Connections

The [REST API](../README.md#contacts-and-chats) stores contact requests and accepted contacts in `veil.contacts`. Only the recipient can accept or reject a request. Creating a chat requires an accepted contact. The server records both users and the selected cipher, mode, and padding in `veil.chats`. Removing a contact prevents new chats between the two users until they reconnect as contacts. Existing chats stay open.

Each browser tab connects to one selected chat at a time. Switching chats closes the previous socket and clears its session key and pending transfers. The WebSocket handshake at `/ws/chats/:id` requires an `Origin` matching `WEB_ORIGIN` exactly and a valid session cookie for a participant in an open chat. The server allows one connection per account per chat and checks the session again before executing each command.

A single server instance tracks presence in memory. When a participant connects or disconnects, each connected client receives a JSON snapshot such as `{"type":"presence","chatId":"…","userIds":["…"],"exchangeId":null}`. The exchange ID is `null` while only one participant is connected. The server pings clients every 30 seconds and drops a connection if the previous ping is still unanswered.

| Action | Effect | WebSocket close code |
| --- | --- | --- |
| Either participant sends `{"type":"leave"}` | The sender leaves the chat. | 1000 |
| The account session expires, is replaced, or is revoked | All connections for that session close. | 4001 |
| The creator sends `{"type":"disconnect","target":"<user UUID>"}` or uses `"both"` as the target | The selected participant or both participants disconnect. | 4002 |
| Either participant calls `POST /chats/:id/close` | Both connections close and the chat permanently enters the `closed` state. | 4003 |
| The client fails to start an exchange or derive a key | The client closes its own connection. | 4004 |

Send each command as a JSON text message. The limit is 65 KiB (66,560 bytes) for a [fragment](#42-encrypted-message-transfer) and 1 KiB for every other command. The server processes commands in arrival order and allows up to eight more to wait during a session check. A participant can still leave if the peer disconnects or rejoins during that check.

The server reports a rejected command as `{"type":"error","code":"forbidden"}`. Other codes include `invalid_command`, `not_connected`, `stale_exchange`, and `already_sent`. Participants can rejoin with a valid session while the chat remains open. See [Session Key Establishment](#41-session-key-establishment) for the effect on chat keys.

### 4.5 Local Message History

The client saves outgoing messages after the final acknowledgment and incoming messages after decryption and frame validation. The `messages` store in IndexedDB (`veil-history`, version 1) holds text as strings and attachments, including images, as native `File` objects.

The client previews PNG, JPEG, GIF, WebP, AVIF, and BMP images inline. The save action streams the file to the destination chosen through `showSaveFilePicker` when available. Other browsers use their regular download settings.

- The key `[accountId, chatId, senderId, id]` keeps the first copy of each message. Two participants can use the same message ID without overwriting each other's records.
- The `byChat` index orders records by `[accountId, chatId, createdAt, senderId, id]`. The client loads the newest 40 messages, displays them oldest first, and fetches earlier pages on demand.

History belongs to the browser profile and origin. Account and chat IDs separate conversations in the UI. Veil stores history in plaintext, so anyone with access to the profile's site data can read it after sign-out. If storage is unavailable or full, the client reports the failure and keeps the message in the current view only.

## 5. Key Architectural Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| System shape | Client–server | Centralizes coordination while keeping cryptographic work on clients. |
| Backend organization | Modular monolith | Keeps related server functions deployable together with explicit module boundaries. |
| Client stack | React + TypeScript + Vite | Supports a browser UI and typed client code. |
| Backend stack | Node.js + NestJS + TypeScript | Provides modules for organizing server features and supports REST and WebSocket interfaces. |
| Backend internal structure | Layered modules with selected Clean/Hexagonal principles | Separates core behavior from transport and storage adapters. |
| Cryptographic core | Independent TypeScript package | Keeps algorithm code reusable and free of framework dependencies. |
| Repository | pnpm workspace monorepo | Coordinates shared packages and applications in one repository. |
| Client–server communication | REST API + WebSocket | Supports request/response actions and live events. |
| Asynchronous delivery | RabbitMQ | Decouples server-side publication and consumption of ciphertext fragments. |
| Server storage | PostgreSQL | Stores server-owned account and chat metadata. |
| Client storage | IndexedDB | Keeps message history in the browser client. |
| Background processing | Web Workers where appropriate | Avoids blocking the UI during suitable client-side work. |
| Architecture records | Lightweight C4-style views and ADRs | Keeps structural views concise and preserves significant decisions over time. |

## 6. Constraints & Security Boundaries

**SRS requirements:**

- RC5 and RC6, and Diffie–Hellman, must be implemented within the project rather than delegated to ready-made implementations ([REQ-087](requirements.md#req-087), [REQ-088](requirements.md#req-088)).
- Outgoing data is encrypted on the client, and incoming data is decrypted there ([REQ-045](requirements.md#req-045), [REQ-060](requirements.md#req-060)).
- The broker receives ciphertext fragments, with its producer and consumer in the server application ([REQ-025](requirements.md#req-025)–[REQ-027](requirements.md#req-027)). Neither the server nor the broker retains a fragment after [delivery](#42-encrypted-message-transfer) ([REQ-028](requirements.md#req-028)).
- Sent and received messages must be stored in a client-side database ([REQ-068](requirements.md#req-068), [REQ-069](requirements.md#req-069)). Parallel encryption is required where feasible ([REQ-046](requirements.md#req-046)).

**Approved architectural choices:**

- Client session secrets and message plaintext stay outside the backend and RabbitMQ. The backend relays public exchange values and ciphertext; IndexedDB is the chosen local history store.
- Web Workers are used where practical for suitable client-side operations. PostgreSQL holds server-owned metadata, not the client's message history.

The design assumes HTTPS and WSS and trusts the server to identify participants and relay their public values faithfully. A server that substitutes those values could establish a separate key with each client. Veil provides no independent peer authentication, key confirmation, or end-to-end message integrity. Further security requirements remain open in [OQ-016](requirements.md#oq-016).

The SRS records the approved platform and technology choices in [OQ-013](requirements.md#oq-013). Significant later decisions should be recorded in [ADRs](decisions/README.md) and reflected here when accepted.
