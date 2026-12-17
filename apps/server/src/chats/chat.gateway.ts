import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { Injectable, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Subscription } from 'rxjs';
import { WebSocket, WebSocketServer } from 'ws';

import { sessionHash, SessionService } from '../auth/session.service.js';
import { parseChatCommand, type ChatCommand } from './chat-command.js';
import { ChatConnections, type ChatConnection } from './chat-connections.js';
import { ChatsService, type Chat } from './chats.service.js';

const path = /^\/ws\/chats\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i;

function commandKind(command: ChatCommand) {
  return command.type === 'key-exchange' ? 'exchange' : 'control';
}

function reject(socket: Duplex, status: number) {
  if (!socket.writable) return;
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// A lost network connection must not reserve the participant's place until session expiry.
function monitor(client: ChatConnection, remaining: number) {
  const { socket } = client;
  const expiry = setTimeout(() => client.disconnect(4001, 'Session ended'), remaining);
  let awaitingPong = false;
  socket.on('pong', () => { awaitingPong = false; });
  const heartbeat = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (awaitingPong) return socket.terminate();
    awaitingPong = true;
    socket.ping();
  }, 30_000);
  socket.once('close', () => {
    clearTimeout(expiry);
    clearInterval(heartbeat);
  });
}

@Injectable()
export class ChatGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  private server?: Server;

  constructor(
    private readonly host: HttpAdapterHost,
    private readonly sessions: SessionService,
    private readonly chats: ChatsService,
    private readonly connections: ChatConnections,
  ) {}

  onApplicationBootstrap() {
    this.server = this.host.httpAdapter.getHttpServer() as Server;
    this.server.on('upgrade', this.upgrade);
  }

  onModuleDestroy() {
    this.server?.off('upgrade', this.upgrade);
    for (const socket of this.sockets.clients) socket.terminate();
    this.sockets.close();
  }

  private readonly upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    void this.join(request, socket, head).catch((error: unknown) => {
      reject(socket, error instanceof NotFoundException ? 404 : 503);
    });
  };

  private async join(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const chatId = path.exec(request.url ?? '')?.[1].toLowerCase();
    if (!chatId) return reject(socket, 404);
    if (request.headers.origin !== this.sessions.origin) return reject(socket, 403);
    const hash = sessionHash(request.headers.cookie);
    if (!hash) return reject(socket, 401);

    // Subscribe before querying so a logout or chat closure also cancels an in-flight join.
    const subscriptions = new Subscription();
    let client: ChatConnection | undefined;
    subscriptions.add(this.sessions.revocations.subscribe((revoked) => {
      if (!revoked.equals(hash)) return;
      if (client) client.disconnect(4001, 'Session ended');
      else reject(socket, 401);
    }));
    subscriptions.add(this.connections.closures.subscribe((id) => {
      if (id !== chatId) return;
      if (client) client.disconnect(4003, 'Chat closed');
      else reject(socket, 409);
    }));
    socket.once('close', () => subscriptions.unsubscribe());

    const user = await this.sessions.lookup(hash);
    if (!user) return reject(socket, 401);
    const deadline = performance.now() + user.remainingMs;
    const chat = await this.chats.getForParticipant(chatId, user.id);
    if (!socket.writable) return;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return reject(socket, 401);
    if (chat.status === 'closed' || this.connections.connected(chatId, user.id)) {
      return reject(socket, 409);
    }

    this.sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => ws.terminate());
      client = this.connections.join(chatId, user.id, ws);
      monitor(client, remaining);
      this.listen(client, chat, user.id, hash);
    });
  }

  private listen(client: ChatConnection, chat: Chat, userId: string, hash: Buffer) {
    const { socket } = client;
    let pending: { exchange: ChatConnection['exchange']; commands: ChatCommand[] } | undefined;
    socket.on('message', async (data, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (binary) return client.disconnect(1003, 'Expected JSON text');
      const command = parseChatCommand(data.toString());
      if (!command) return client.error('invalid_command');
      const { exchange } = client;
      if (command.type === 'key-exchange') {
        if (!exchange) return client.error('not_connected');
        if (command.exchangeId !== exchange.id) return client.error('stale_exchange');
      }

      // Allow one automatic key exchange and one user command in arrival order.
      if (pending?.exchange === exchange) {
        if (pending.commands.some((item) => commandKind(item) === commandKind(command))) {
          return client.disconnect(1008, 'Command in progress');
        }
        pending.commands.push(command);
        return;
      }
      const batch = { exchange, commands: [command] };
      pending = batch;
      try {
        for (const item of batch.commands) {
          const user = await this.sessions.lookup(hash);
          if (socket.readyState !== WebSocket.OPEN) return;
          if (user?.id !== userId) return client.disconnect(4001, 'Session ended');
          if (item.type !== 'leave' && client.exchange !== exchange) {
            client.error('stale_exchange');
            continue;
          }
          this.connections.command(chat, userId, client, item);
          if (socket.readyState !== WebSocket.OPEN) return;
        }
      } catch {
        if (client.exchange === exchange) client.disconnect(1011, 'Command failed');
      } finally {
        if (pending === batch) pending = undefined;
      }
    });
  }
}
