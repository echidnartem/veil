import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  connect, IllegalOperationError, type ChannelModel, type ConfirmChannel, type ConsumeMessage, type RecoveringChannelModel,
} from 'amqplib';

import { rabbitmqUrl } from '../config.js';

export const deliveryTimeout = 20_000;

interface Pending {
  digest: string;
  deliver: (frame: string) => void;
  fail: () => void;
  message?: ConsumeMessage;
}

function digest(frame: string | Buffer) {
  return createHash('sha256').update(frame).digest('hex');
}

function settle(channel: ConfirmChannel, message: ConsumeMessage, action: 'ack' | 'reject') {
  try {
    if (action === 'ack') channel.ack(message);
    else channel.reject(message, false);
    return true;
  } catch (error) {
    // amqplib stops accepting writes before emitting close.
    if (error instanceof IllegalOperationError) return false;
    throw error;
  }
}

@Injectable()
export class FragmentBroker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FragmentBroker.name);
  private readonly pending = new Map<string, Pending>();
  private connection?: RecoveringChannelModel;
  private channel?: ConfirmChannel;
  private writable = false;
  private queue = '';

  async onModuleInit() {
    this.connection = await connect(rabbitmqUrl(), {
      timeout: 5000,
      recovery: { initialMaxRetries: 0, setup: (model: ChannelModel) => this.setup(model) },
    });
    this.connection.on('error', () => this.logger.warn('RabbitMQ connection interrupted'));
  }

  private async setup(model: ChannelModel) {
    const channel = await model.createConfirmChannel();
    channel.on('error', () => this.logger.warn('RabbitMQ channel interrupted'));
    channel.on('drain', () => {
      if (this.channel === channel) this.writable = true;
    });
    const retire = () => {
      if (this.channel !== channel) return;
      this.channel = undefined;
      for (const id of this.pending.keys()) this.fail(id);
      // A channel failure also needs a new exclusive queue.
      void model.close().catch(() => {});
    };
    channel.once('close', retire);
    const { queue } = await channel.assertQueue('', {
      exclusive: true, durable: false, autoDelete: true, messageTtl: deliveryTimeout,
      maxLength: 256, overflow: 'reject-publish',
    });
    await channel.prefetch(64);
    channel.on('return', (message) => this.fail(message.properties.messageId));
    await channel.consume(queue, (message) => {
      if (!message) return retire();
      const item = this.pending.get(message.properties.messageId);
      // Never derive a destination from a broker message. Only a live publication can route it.
      if (!item || item.message || item.digest !== digest(message.content)) {
        settle(channel, message, 'reject');
        return;
      }
      item.message = message;
      item.deliver(message.content.toString('utf8'));
    }, { noAck: false });
    this.queue = queue;
    this.channel = channel;
    this.writable = true;
  }

  publish(frame: string, deliver: Pending['deliver'], fail: Pending['fail']): string | undefined {
    const channel = this.channel;
    if (!channel || !this.writable || this.pending.size >= 256) return;
    const messageId = randomUUID();
    this.pending.set(messageId, { digest: digest(frame), deliver, fail });
    try {
      // A false result still accepts this fragment, but later publications must wait for drain.
      this.writable = channel.sendToQueue(this.queue, Buffer.from(frame), {
        messageId, contentType: 'application/json', mandatory: true, persistent: false,
      }, (error) => {
        if (error) this.fail(messageId);
      });
      return messageId;
    } catch (error) {
      this.pending.delete(messageId);
      if (!(error instanceof IllegalOperationError)) throw error;
      return;
    }
  }

  retry(id: string, frame: string): boolean {
    const item = this.pending.get(id);
    if (!item || item.digest !== digest(frame)) return false;
    if (item.message) item.deliver(item.message.content.toString('utf8'));
    return true;
  }

  acknowledge(id: string): boolean {
    const item = this.pending.get(id);
    if (!item?.message || !this.channel) return false;
    if (!settle(this.channel, item.message, 'ack')) return false;
    this.pending.delete(id);
    return true;
  }

  discard(id: string) {
    const item = this.pending.get(id);
    this.pending.delete(id);
    if (item?.message && this.channel) settle(this.channel, item.message, 'reject');
  }

  private fail(id: string) {
    const item = this.pending.get(id);
    this.discard(id);
    item?.fail();
  }

  async onModuleDestroy() {
    await this.connection?.close();
  }
}
