import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { WebSocket } from 'ws';

import type { Chat } from './chats.service.js';

export interface ChatConnection {
  socket: WebSocket;
  disconnect(code: number, reason: string): void;
}

type Room = Map<string, ChatConnection>;

function presence(chatId: string, room: Room) {
  const members = [...room].filter(([, { socket }]) => socket.readyState === WebSocket.OPEN);
  const event = JSON.stringify({ type: 'presence', chatId, userIds: members.map(([id]) => id) });
  for (const [, { socket }] of members) socket.send(event);
}

@Injectable()
export class ChatConnections {
  private readonly rooms = new Map<string, Room>();
  private readonly closed = new Subject<string>();
  readonly closures = this.closed.asObservable();

  closeChat(chatId: string) {
    this.rooms.delete(chatId);
    this.closed.next(chatId);
  }

  connected(chatId: string, userId: string) {
    return this.rooms.get(chatId)?.get(userId)?.socket.readyState === WebSocket.OPEN;
  }

  private remove(chatId: string, userId: string, socket: WebSocket) {
    const room = this.rooms.get(chatId);
    // A replacement may already be connected while the old socket is closing.
    if (room?.get(userId)?.socket !== socket) return;
    room.delete(userId);
    if (room.size === 0) this.rooms.delete(chatId);
    else presence(chatId, room);
  }

  join(chatId: string, userId: string, socket: WebSocket): ChatConnection {
    const room = this.rooms.get(chatId) ?? new Map<string, ChatConnection>();
    const leave = () => this.remove(chatId, userId, socket);
    const connection: ChatConnection = {
      socket,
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

  command(chat: Chat, userId: string, client: ChatConnection, message: unknown) {
    const error = (code: string) => client.socket.send(JSON.stringify({ type: 'error', code }));
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return error('invalid_command');
    }
    if (message.type === 'leave') return client.disconnect(1000, 'Left chat');
    if (message.type !== 'disconnect' || !('target' in message)) return error('invalid_command');
    if (userId !== chat.creatorId) return error('forbidden');

    const { target } = message;
    if (target !== 'both' && target !== chat.creatorId && target !== chat.contactId) {
      return error('invalid_command');
    }
    const room = this.rooms.get(chat.id);
    if (room?.get(userId) !== client) return error('not_connected');
    if (target !== 'both' && !this.connected(chat.id, target)) return error('not_connected');
    if (target === 'both') this.rooms.delete(chat.id);
    for (const [id, participant] of room) {
      if (target === 'both' || target === id) participant.disconnect(4002, 'Disconnected by creator');
    }
  }
}
