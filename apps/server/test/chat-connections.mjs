import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';

function next(socket, event) {
  return once(socket, event, { signal: AbortSignal.timeout(5000) });
}

async function message(socket) {
  const [data] = await next(socket, 'message');
  return JSON.parse(data.toString());
}

async function closed(socket, expected) {
  const [code] = await next(socket, 'close');
  assert.equal(code, expected);
}

function share(exchangeId, value = '2') {
  return { type: 'key-exchange', exchangeId, publicValue: value.padStart(768, '0') };
}

async function rejected(socket, command, code) {
  socket.send(JSON.stringify(command));
  assert.deepEqual(await message(socket), { type: 'error', code });
}

export async function testChatConnections(t, api, alice, bob, outsider, pool) {
  function holdNextLookup(t) {
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    t.after(() => resume.resolve());
    const query = pool.query.bind(pool);
    t.mock.method(pool, 'query', async (...args) => {
      const result = await query(...args);
      started.resolve();
      await resume.promise;
      return result;
    }, { times: 1 });
    return { started: started.promise, resume: resume.resolve };
  }

  async function setExpiry(actor, seconds) {
    const token = actor.cookie.split('=')[1];
    const { rowCount } = await pool.query(
      "UPDATE veil.sessions SET expires_at = now() + $2 * interval '1 second' WHERE token_hash = $1",
      [createHash('sha256').update(token).digest(), seconds],
    );
    assert.equal(rowCount, 1);
  }

  async function createChat(t) {
    const response = await api.request(alice, 'POST', '/chats', {
      contactId: bob.id, cipher: 'rc6', mode: 'ctr',
    });
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const url = new URL(`/ws/chats/${id}`, api.baseUrl);
    url.protocol = 'ws:';

    function join(actor, origin = 'https://veil.example') {
      const socket = new WebSocket(url, {
        headers: actor ? { cookie: actor.cookie } : {},
        origin,
        handshakeTimeout: 4000,
      });
      t.after(() => socket.terminate());
      return socket;
    }

    async function denied(actor, status, origin) {
      const socket = join(actor, origin);
      await assert.rejects(next(socket, 'open'), new RegExp(`Unexpected server response: ${status}`));
    }

    async function presence(socket, ...users) {
      const event = await message(socket);
      assert.equal(event.type, 'presence');
      assert.equal(event.chatId, id);
      assert.deepEqual(event.userIds.sort(), users.map((user) => user.id).sort());
      if (users.length === 1) assert.equal(event.exchangeId, null);
      else assert.match(event.exchangeId, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
      return event.exchangeId;
    }

    async function joinPeer(creator) {
      const peer = join(bob);
      const [exchangeId, peerExchangeId] = await Promise.all([presence(creator, alice, bob), presence(peer, alice, bob)]);
      assert.equal(exchangeId, peerExchangeId);
      return { peer, exchangeId };
    }

    async function joinBoth() {
      const creator = join(alice);
      await presence(creator, alice);
      return { creator, ...await joinPeer(creator) };
    }

    return { id, join, denied, presence, joinPeer, joinBoth };
  }

  await t.test('a chat handshake requires a trusted origin, session and participant', async (t) => {
    const chat = await createChat(t);
    await chat.denied(alice, 403, null);
    await chat.denied(alice, 403, 'https://foreign.example');
    await chat.denied(null, 401);
    await chat.denied(outsider, 404);
    const creator = chat.join(alice);
    await chat.presence(creator, alice);
    await chat.denied(alice, 409);
  });

  await t.test('each participant can relay one public value exclusively to the peer', async (t) => {
    const chat = await createChat(t);
    const { creator, peer, exchangeId } = await chat.joinBoth();
    const fromAlice = share(exchangeId);
    const fromBob = share(exchangeId, '4');
    const received = [];
    for (const socket of [creator, peer]) {
      socket.on('message', (data) => {
        const event = JSON.parse(data.toString());
        if (event.type === 'key-exchange') received.push(event);
      });
    }
    creator.send(JSON.stringify(fromAlice));
    assert.deepEqual(await message(peer), { ...fromAlice, userId: alice.id });
    await rejected(creator, fromAlice, 'already_sent');
    await rejected(creator, fromBob, 'already_sent');
    peer.send(JSON.stringify(fromBob));
    assert.deepEqual(await message(creator), { ...fromBob, userId: bob.id });
    await rejected(peer, fromBob, 'already_sent');
    assert.equal(received.length, 2);
  });

  await t.test('invalid public values, forged identities and extra fields never reach the peer', async (t) => {
    const chat = await createChat(t);
    const { creator, peer, exchangeId } = await chat.joinBoth();
    const valid = share(exchangeId);
    const received = [];
    peer.on('message', (data) => received.push(JSON.parse(data.toString())));
    for (const publicValue of [
      undefined, null, 2, '0'.repeat(768), '1'.padStart(768, '0'), 'A'.repeat(768),
      'g'.repeat(768), '2'.repeat(767), '2'.repeat(769),
    ]) {
      await rejected(creator, { ...valid, publicValue }, 'invalid_command');
    }
    for (const extra of [{ userId: bob.id }, { target: outsider.id }, { privateValue: 'secret' }, { exchangeId: null }]) {
      await rejected(creator, { ...valid, ...extra }, 'invalid_command');
    }
    creator.send(JSON.stringify(valid));
    await message(peer);
    assert.deepEqual(received, [{ ...valid, userId: alice.id }]);
  });

  await t.test('a rejoin starts a fresh exchange and rejects stale values from either side', async (t) => {
    const chat = await createChat(t);
    const { creator, peer, exchangeId } = await chat.joinBoth();
    const old = share(exchangeId);
    creator.send(JSON.stringify(old));
    await message(peer);
    peer.send(JSON.stringify({ type: 'leave' }));
    await Promise.all([closed(peer, 1000), chat.presence(creator, alice)]);
    await rejected(creator, old, 'not_connected');

    const replacement = await chat.joinPeer(creator);
    assert.notEqual(replacement.exchangeId, exchangeId);
    await rejected(replacement.peer, old, 'stale_exchange');
    // A suspended tab can process the old and new presence events back to back.
    const update = share(replacement.exchangeId, '4');
    const stale = rejected(creator, old, 'stale_exchange');
    const received = message(replacement.peer);
    creator.send(JSON.stringify(update));
    const [, relayed] = await Promise.all([stale, received]);
    assert.deepEqual(relayed, { ...update, userId: alice.id });
  });

  await t.test('both participants can leave during overlapping session checks', { timeout: 10_000 }, async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    const lookup = holdNextLookup(t);
    creator.send(JSON.stringify({ type: 'leave' }));
    await lookup.started;
    peer.send(JSON.stringify({ type: 'leave' }));
    await Promise.all([closed(peer, 1000), chat.presence(creator, alice)]);
    const left = closed(creator, 1000);
    lookup.resume();
    await left;
    await chat.joinBoth();
  });

  await t.test('a disconnect can follow an automatic key exchange without an acknowledgement', async (t) => {
    const chat = await createChat(t);
    const { creator, peer, exchangeId } = await chat.joinBoth();
    const value = share(exchangeId);
    const received = message(peer);
    const disconnected = closed(peer, 4002);
    const alone = chat.presence(creator, alice);
    creator.send(JSON.stringify(value));
    creator.send(JSON.stringify({ type: 'disconnect', target: bob.id }));
    const [relayed] = await Promise.all([received, disconnected, alone]);
    assert.deepEqual(relayed, { ...value, userId: alice.id });
  });

  await t.test('a delayed disconnect cannot target a replacement socket', { timeout: 10_000 }, async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    const lookup = holdNextLookup(t);
    creator.send(JSON.stringify({ type: 'disconnect', target: bob.id }));
    await lookup.started;
    peer.send(JSON.stringify({ type: 'leave' }));
    await Promise.all([closed(peer, 1000), chat.presence(creator, alice)]);
    const replacement = await chat.joinPeer(creator);
    const current = share(replacement.exchangeId);
    creator.send(JSON.stringify(current));
    assert.deepEqual(await message(replacement.peer), { ...current, userId: alice.id });
    const reply = message(creator);
    lookup.resume();
    assert.deepEqual(await reply, { type: 'error', code: 'stale_exchange' });
    await rejected(creator, current, 'already_sent');
  });

  await t.test('leaving or disconnecting one or both participants permits rejoining', async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    for (const target of [alice.id, 'both']) {
      peer.send(JSON.stringify({ type: 'disconnect', target }));
      const error = await message(peer);
      assert.equal(error.type, 'error');
      assert.equal(error.code, 'forbidden');
    }
    peer.send(JSON.stringify({ type: 'leave' }));
    await Promise.all([closed(peer, 1000), chat.presence(creator, alice)]);

    const { peer: returning } = await chat.joinPeer(creator);
    creator.send(JSON.stringify({ type: 'disconnect', target: bob.id }));
    await Promise.all([closed(returning, 4002), chat.presence(creator, alice)]);

    const { peer: reconnected } = await chat.joinPeer(creator);
    creator.send(JSON.stringify({ type: 'disconnect', target: 'both' }));
    await Promise.all([closed(creator, 4002), closed(reconnected, 4002)]);
    await chat.joinBoth();
  });

  await t.test('disconnect updates presence before the peer acknowledges the close', async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    peer.pause();
    creator.send(JSON.stringify({ type: 'disconnect', target: bob.id }));
    await chat.presence(creator, alice);

    const replacement = await chat.joinPeer(creator);
    const disconnected = closed(peer, 4002);
    peer.resume();
    await disconnected;
    await chat.denied(bob, 409);
    const current = share(replacement.exchangeId);
    creator.send(JSON.stringify(current));
    assert.deepEqual(await message(replacement.peer), { ...current, userId: alice.id });
  });

  await t.test('invalid commands cannot disconnect a participant', async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    for (const invalid of ['{', 'null', '{}', JSON.stringify({ type: 'disconnect', target: outsider.id })]) {
      creator.send(invalid);
      assert.deepEqual(await message(creator), { type: 'error', code: 'invalid_command' });
    }
    creator.send(JSON.stringify({ type: 'disconnect', target: alice.id }));
    await Promise.all([closed(creator, 4002), chat.presence(peer, bob)]);
  });

  await t.test('closing a chat disconnects both clients and prevents rejoining', async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    const [response] = await Promise.all([
      api.request(bob, 'POST', `/chats/${chat.id}/close`),
      closed(creator, 4003),
      closed(peer, 4003),
    ]);
    assert.equal(response.status, 200);
    await chat.denied(alice, 409);
    await chat.denied(bob, 409);
  });

  await t.test('signing in again disconnects the old session and allows the new one to join', async (t) => {
    const chat = await createChat(t);
    const previous = await api.signIn(alice.login);
    const creator = chat.join(previous);
    await chat.presence(creator, alice);
    const { peer } = await chat.joinPeer(creator);
    const [renewed] = await Promise.all([
      api.signIn(alice.login, previous),
      closed(creator, 4001),
      chat.presence(peer, bob),
    ]);
    assert.equal(renewed.id, alice.id);
    assert.notEqual(renewed.cookie, previous.cookie);
    await chat.denied(previous, 401);
    const replacement = chat.join(renewed);
    await Promise.all([chat.presence(peer, alice, bob), chat.presence(replacement, alice, bob)]);
  });

  for (const offset of [-60_000, 60_000]) {
    await t.test(`an idle connection expires on database time with ${offset} ms clock skew`, async (t) => {
      const chat = await createChat(t);
      const session = await api.signIn(alice.login);
      await setExpiry(session, 1);
      const now = Date.now;
      t.mock.method(Date, 'now', () => now() + offset);
      const socket = chat.join(session);
      await chat.presence(socket, alice);
      await closed(socket, 4001);
      await chat.denied(session, 401);
    });
  }

  await t.test('a disconnect command rechecks the session before affecting the peer', async (t) => {
    const chat = await createChat(t);
    const session = await api.signIn(alice.login);
    const creator = chat.join(session);
    await chat.presence(creator, alice);
    const { peer } = await chat.joinPeer(creator);
    await setExpiry(session, -1);
    creator.send(JSON.stringify({ type: 'disconnect', target: 'both' }));
    await Promise.all([closed(creator, 4001), chat.presence(peer, bob)]);
  });

  await t.test('an expired sender cannot relay a public value', async (t) => {
    const chat = await createChat(t);
    const session = await api.signIn(bob.login);
    const peer = chat.join(session);
    await chat.presence(peer, bob);
    const creator = chat.join(alice);
    const [exchangeId] = await Promise.all([chat.presence(creator, alice, bob), chat.presence(peer, alice, bob)]);
    await setExpiry(session, -1);
    peer.send(JSON.stringify(share(exchangeId)));
    await Promise.all([closed(peer, 4001), chat.presence(creator, alice)]);
  });

  await t.test('logout removes the revoked session from an active chat', async (t) => {
    const chat = await createChat(t);
    const { creator, peer } = await chat.joinBoth();
    const [response] = await Promise.all([
      api.request(bob, 'POST', '/auth/logout'),
      closed(peer, 4001),
      chat.presence(creator, alice),
    ]);
    assert.equal(response.status, 204);
    await chat.denied(bob, 401);
  });
}
