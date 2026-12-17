import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { WebSocket } from 'ws';

import type { ChatCommand } from './chat-command.js';
import type { Chat } from './chats.service.js';
import { FragmentTransfers } from './fragment-transfers.js';

export interface ChatConnection {
  socket: WebSocket;
  exchange: { id: string; sent: boolean } | null;
  error(code: string): void;
  disconnect(code: number, reason: string): void;
}

type Room = Map<string, ChatConnection>;

function presence(chatId: string, room: Room) {
  const members = [...room].filter(([, { socket }]) => socket.readyState === WebSocket.OPEN);
  const exchangeId = members.length === 2 ? randomUUID() : null;
  const event = JSON.stringify({ type: 'presence', chatId, userIds: members.map(([id]) => id), exchangeId });
  for (const [, client] of members) {
    client.exchange = exchangeId ? { id: exchangeId, sent: false } : null;
    client.socket.send(event);
  }
}

@Injectable()
export class ChatConnections {
  private readonly rooms = new Map<string, Room>();
  private readonly closed = new Subject<string>();
  readonly closures = this.closed.asObservable();

  constructor(private readonly transfers: FragmentTransfers) {}

  private clearRoom(chatId: string) {
    const room = this.rooms.get(chatId);
    if (room) for (const client of room.values()) this.transfers.reset(client);
    this.rooms.delete(chatId);
  }

  closeChat(chatId: string) {
    this.clearRoom(chatId);
    this.closed.next(chatId);
  }

  connected(chatId: string, userId: string) {
    return this.rooms.get(chatId)?.get(userId)?.socket.readyState === WebSocket.OPEN;
  }

  private remove(chatId: string, userId: string, socket: WebSocket) {
    const room = this.rooms.get(chatId);
    // A replacement may already be connected while the old socket is closing.
    if (room?.get(userId)?.socket !== socket) return;
    for (const client of room.values()) this.transfers.reset(client);
    room.delete(userId);
    if (room.size === 0) this.rooms.delete(chatId);
    else presence(chatId, room);
  }

  join(chatId: string, userId: string, socket: WebSocket): ChatConnection {
    const room = this.rooms.get(chatId) ?? new Map<string, ChatConnection>();
    for (const client of room.values()) this.transfers.reset(client);
    const leave = () => this.remove(chatId, userId, socket);
    const connection: ChatConnection = {
      socket,
      exchange: null,
      error(code) {
        socket.send(JSON.stringify({ type: 'error', code }));
      },
      disconnect(code, reason) {
        socket.close(code, reason);
        leave();
      },
    };
    this.rooms.set(chatId, room);
    room.set(userId, connection);
    socket.once('close', leave);
    presence(chatId, room);
    return connection;
  }

  command(chat: Chat, userId: string, client: ChatConnection, message: ChatCommand) {
    const room = this.rooms.get(chat.id);
    if (room?.get(userId) !== client) return client.error('not_connected');
    if (message.type === 'leave') return client.disconnect(1000, 'Left chat');
    if ('exchangeId' in message) {
      const peerId = userId === chat.creatorId ? chat.contactId : chat.creatorId;
      const peer = room.get(peerId);
      if (!client.exchange || peer?.socket.readyState !== WebSocket.OPEN) return client.error('not_connected');
      if (message.type !== 'key-exchange') return this.transfers.command(client, peer, userId, message);
      if (client.exchange.sent) return client.error('already_sent');
      client.exchange.sent = true;
      return peer.socket.send(JSON.stringify({ ...message, userId }));
    }
    if (userId !== chat.creatorId) return client.error('forbidden');

    const { target } = message;
    if (target !== 'both' && target !== chat.creatorId && target !== chat.contactId) {
      return client.error('invalid_command');
    }
    if (target !== 'both' && !this.connected(chat.id, target)) return client.error('not_connected');
    if (target === 'both') this.clearRoom(chat.id);
    for (const [id, participant] of room) {
      if (target === 'both' || target === id) participant.disconnect(4002, 'Disconnected by creator');
    }
  }
}
