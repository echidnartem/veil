import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from 'amqplib';

function temporaryBroker(t) {
  const user = `veil_${randomBytes(12).toString('hex')}`;
  const password = randomBytes(24).toString('hex');

  function docker(...args) {
    return execFileSync('docker', args, {
      windowsHide: true,
      encoding: 'utf8',
      timeout: args[0] === 'create' ? 120000 : 15000,
      env: { ...process.env, RABBITMQ_DEFAULT_USER: user, RABBITMQ_DEFAULT_PASS: password },
    }).trim();
  }

  // Register cleanup before startup so a failed start or readiness check cannot leak the broker.
  const id = docker('create', '--rm', '--publish', '127.0.0.1::5672',
    '--env', 'RABBITMQ_DEFAULT_USER', '--env', 'RABBITMQ_DEFAULT_PASS', 'rabbitmq:4-alpine');
  t.after(() => {
    try {
      docker('rm', '--force', id);
    } catch (error) {
      if (!error.stderr?.includes('No such container')) throw error;
    }
  });
  docker('start', id);
  const address = docker('port', id, '5672/tcp');
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error('Unexpected RabbitMQ port mapping');
  return `amqp://${user}:${password}@${address}`;
}

export async function startRabbit(t) {
  const url = process.env.TEST_RABBITMQ_URL || temporaryBroker(t);
  const deadline = performance.now() + 60000;
  for (;;) {
    try {
      const connection = await connect(url, { timeout: 2000, signal: AbortSignal.timeout(3000) });
      await connection.close();
      return url;
    } catch (cause) {
      if (performance.now() >= deadline) throw new Error('RabbitMQ did not become ready', { cause });
      await delay(500);
    }
  }
}

export async function testBroker(t, broker) {
  const frame = JSON.stringify({ type: 'fragment', data: 'AQ==' });

  function fillWriteBuffer(t) {
    const { channel } = broker;
    const send = channel.sendToQueue.bind(channel);
    // Publish to the real queue and simulate the write that filled the buffer.
    t.mock.method(channel, 'sendToQueue', (...args) => {
      send(...args);
      return false;
    }, { times: 1 });
  }

  async function publish(onFailure = () => {}) {
    const received = Promise.withResolvers();
    const id = broker.publish(frame, received.resolve, onFailure);
    assert.ok(id);
    assert.equal(await received.promise, frame);
    return id;
  }

  await t.test('settled fragments are released and cannot be recovered from RabbitMQ', { timeout: 5000 }, async (t) => {
    const { channel } = broker;
    assert.equal(broker.pending.size, 0);
    const deliveries = [];
    const record = (message) => deliveries.push(message.properties.messageId);
    channel.on('delivery', record);
    t.after(() => channel.off('delivery', record));
    const delivered = await publish();
    assert.ok(broker.acknowledge(delivered));
    const cancelled = await publish();
    broker.discard(cancelled);
    assert.equal(broker.retry(delivered, frame), false);
    assert.equal(broker.retry(cancelled, frame), false);

    // Request redelivery of anything still unacknowledged, then wait for a fresh delivery.
    await channel.recover();
    const marker = await publish();
    assert.ok(broker.acknowledge(marker));
    assert.deepEqual(deliveries, [delivered, cancelled, marker]);
    assert.equal((await channel.checkQueue(broker.queue)).messageCount, 0);
    assert.equal(broker.pending.size, 0);
  });

  await t.test('a full write buffer pauses new publications until drain', { timeout: 5000 }, async (t) => {
    fillWriteBuffer(t);
    const accepted = await publish();
    broker.discard(accepted);
    assert.equal(broker.publish(frame, () => {}, () => {}), undefined);
    assert.equal(broker.pending.size, 0);
    broker.channel.emit('drain');
    assert.ok(broker.acknowledge(await publish()));
  });

  await t.test('a channel failure drops pending deliveries and rebuilds the queue', { timeout: 10000 }, async (t) => {
    const oldChannel = broker.channel;
    const oldQueue = broker.queue;
    const cancelled = await publish();
    let failed = false;
    fillWriteBuffer(t);
    const pending = await publish(() => { failed = true; });
    const connected = once(broker.connection, 'connect', { signal: AbortSignal.timeout(8000) });
    const closing = oldChannel.close();
    broker.discard(cancelled);
    assert.equal(broker.acknowledge(pending), false);
    await closing;
    await connected;
    assert.ok(failed);
    assert.notEqual(broker.queue, oldQueue);
    assert.equal(broker.retry(pending, frame), false);
    fillWriteBuffer(t);
    assert.ok(broker.acknowledge(await publish()));
    oldChannel.emit('drain');
    assert.equal(broker.publish(frame, () => {}, () => {}), undefined);
    broker.channel.emit('drain');
    assert.ok(broker.acknowledge(await publish()));
  });
}
