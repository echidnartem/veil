import { Injectable } from '@nestjs/common';
import { WebSocket } from 'ws';

import { fragmentBytes, maxFrameBytes, type Fragment, type TransferCommand } from './chat-command.js';
import type { ChatConnection } from './chat-connections.js';
import { deliveryTimeout, FragmentBroker } from './fragment-broker.js';

interface Transfer {
  id: number;
  totalBytes: number;
  iv: string | null;
  next: number;
  state: 'active' | 'cancelled' | 'complete';
  pending?: string;
  timer?: NodeJS.Timeout;
}

function notify(client: ChatConnection, event: object) {
  if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(event));
}

@Injectable()
export class FragmentTransfers {
  // One outbound transfer per socket. Only the last receipt survives completion.
  private readonly outgoing = new WeakMap<ChatConnection, Transfer>();

  constructor(private readonly broker: FragmentBroker) {}

  reset(sender: ChatConnection) {
    const transfer = this.outgoing.get(sender);
    if (transfer) this.release(transfer);
    this.outgoing.delete(sender);
  }

  private release(transfer: Transfer) {
    clearTimeout(transfer.timer);
    if (transfer.pending) this.broker.discard(transfer.pending);
    transfer.pending = undefined;
    transfer.timer = undefined;
  }

  private cancel(sender: ChatConnection, receiver: ChatConnection, transfer: Transfer, reason: string) {
    if (this.outgoing.get(sender) !== transfer || transfer.state !== 'active') return;
    this.release(transfer);
    transfer.state = 'cancelled';
    const event = {
      type: 'transfer-cancelled', exchangeId: sender.exchange?.id, transferId: transfer.id, reason,
    };
    notify(sender, { ...event, direction: 'outgoing' });
    notify(receiver, { ...event, direction: 'incoming' });
  }

  private armTimeout(sender: ChatConnection, peer: ChatConnection, transfer: Transfer) {
    clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => this.cancel(sender, peer, transfer, 'timeout'), deliveryTimeout);
  }

  command(client: ChatConnection, peer: ChatConnection, userId: string, command: TransferCommand) {
    if (!client.exchange?.sent || !peer.exchange?.sent) return client.error('exchange_pending');
    if (command.type === 'fragment') return this.publish(client, peer, userId, command);

    const sender = command.type === 'cancel-transfer' && command.direction === 'outgoing' ? client : peer;
    const transfer = this.outgoing.get(sender);
    if (command.type === 'cancel-transfer') {
      if (transfer?.id === command.transferId) {
        this.cancel(sender, sender === peer ? client : peer, transfer, 'cancelled');
      }
      return;
    }

    if (!transfer || transfer.id !== command.transferId || transfer.state === 'cancelled') {
      return client.error('invalid_ack');
    }
    if (command.index < transfer.next) return;
    if (command.index !== transfer.next || !transfer.pending || !this.broker.acknowledge(transfer.pending)) {
      return client.error('invalid_ack');
    }
    transfer.pending = undefined;
    transfer.next++;
    if (transfer.next * fragmentBytes >= transfer.totalBytes) {
      transfer.state = 'complete';
      this.release(transfer);
    } else {
      this.armTimeout(sender, client, transfer);
    }
    notify(sender, command);
  }

  private publish(sender: ChatConnection, peer: ChatConnection, userId: string, command: Fragment) {
    const { exchangeId, transferId, totalBytes, iv, index } = command;
    let transfer = this.outgoing.get(sender);
    if (!transfer || transferId > transfer.id) {
      if (transfer?.state === 'active') return sender.error('transfer_in_progress');
      if (index !== 0) return sender.error('unexpected_index');
      transfer = { id: transferId, totalBytes, iv, next: 0, state: 'active' };
      this.outgoing.set(sender, transfer);
    }
    if (transferId !== transfer.id || transfer.state === 'cancelled') return sender.error('stale_transfer');
    if (iv !== transfer.iv || totalBytes !== transfer.totalBytes) return sender.error('fragment_conflict');
    if (index < transfer.next) return notify(sender, { type: 'fragment-ack', exchangeId, transferId, index });
    if (index !== transfer.next) return sender.error('unexpected_index');
    const frame = JSON.stringify({ ...command, userId });
    if (transfer.pending) {
      if (!this.broker.retry(transfer.pending, frame)) sender.error('fragment_conflict');
      return;
    }

    this.armTimeout(sender, peer, transfer);
    transfer.pending = this.broker.publish(frame, (body) => {
      if (peer.socket.readyState !== WebSocket.OPEN || peer.exchange?.id !== exchangeId
        || sender.socket.readyState !== WebSocket.OPEN || sender.exchange?.id !== exchangeId
        || peer.socket.bufferedAmount > maxFrameBytes * 2) {
        return this.cancel(sender, peer, transfer, 'unavailable');
      }
      peer.socket.send(body);
    }, () => this.cancel(sender, peer, transfer, 'unavailable'));
    if (!transfer.pending) this.cancel(sender, peer, transfer, 'unavailable');
  }
}
