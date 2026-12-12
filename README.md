# Veil

Veil is an experimental project for one-to-one encrypted messaging. The planned system has a browser client, a networked console server, and asynchronous ciphertext delivery. Its cryptographic core is designed around in-project RC5, RC6, and Diffie–Hellman implementations.

See the [Software Requirements Specification](docs/requirements.md) for technical requirements and open design questions, and the [Software Architecture](docs/architecture.md) for the current system design.

## Development

Use Node.js 22.13 or later and the pnpm version pinned in `package.json`. From the repository root:

```sh
pnpm install
pnpm --filter @veil/crypto typecheck
pnpm test
```

The crypto package uses Node.js's built-in `node:test` runner for runtime tests, including integration tests through the public package API. The test command also checks the TypeScript API contract.
