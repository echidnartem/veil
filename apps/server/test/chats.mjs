import assert from 'node:assert/strict';

export async function testChats(t, api, alice, bob, outsider) {
  const create = (actor, contactId, settings) =>
    api.request(actor, 'POST', '/chats', { contactId, ...settings });
  const get = (actor, id) => api.request(actor, 'GET', `/chats/${id}`);
  const close = (actor, id) => api.request(actor, 'POST', `/chats/${id}/close`);
  const settings = { cipher: 'rc6', mode: 'cbc', padding: 'pkcs7' };

  async function list(actor) {
    const response = await api.request(actor, 'GET', '/chats');
    assert.equal(response.status, 200);
    return response.json();
  }

  await t.test('only signed-in users can start chats with accepted contacts', async () => {
    assert.equal((await create(null, bob.id, settings)).status, 401);
    assert.equal((await create(alice, 'invalid', settings)).status, 400);
    assert.equal((await create(alice, [bob.id], settings)).status, 400);
    assert.equal((await create(alice, alice.id, settings)).status, 400);
    assert.equal((await create(alice, outsider.id, settings)).status, 403);
    const pending = await api.request(alice, 'POST', '/contacts/requests', { login: outsider.login });
    assert.equal(pending.status, 201);
    const { id } = await pending.json();
    assert.equal((await create(outsider, alice.id, settings)).status, 403);
    assert.equal((await api.request(outsider, 'POST', `/contacts/requests/${id}/reject`)).status, 204);
    assert.deepEqual(await list(alice), []);
  });

  await t.test('invalid cipher settings never create a chat', async () => {
    for (const invalid of [
      { cipher: 'aes', mode: 'ctr' },
      { cipher: 'rc6', mode: 'unknown' },
      { cipher: 'rc5', mode: 'cbc', padding: 'unknown' },
      { cipher: 'rc6', mode: 'ctr', padding: null },
      ...['ecb', 'cbc', 'pcbc'].map((mode) => ({ cipher: 'rc6', mode })),
      ...['cfb', 'ofb', 'ctr', 'random-delta'].map((mode) => ({ ...settings, mode })),
    ]) {
      assert.equal((await create(alice, bob.id, invalid)).status, 400);
    }
    assert.deepEqual(await list(bob), []);
  });

  await t.test('only participants can read and close a chat, and closing removes it from both lists', async () => {
    const created = await create(alice, bob.id, settings);
    assert.equal(created.status, 201);
    const chat = await created.json();
    assert.deepEqual(chat, {
      id: chat.id, creatorId: alice.id, contactId: bob.id, ...settings, status: 'open',
    });
    assert.equal((await get(outsider, chat.id)).status, 404);
    assert.equal((await close(outsider, chat.id)).status, 404);
    assert.deepEqual(await list(outsider), []);
    for (const user of [alice, bob]) {
      assert.deepEqual(await list(user), [chat]);
      assert.deepEqual(await (await get(user, chat.id)).json(), chat);
    }

    const result = await close(bob, chat.id);
    assert.equal(result.status, 200);
    const closed = { ...chat, status: 'closed' };
    assert.deepEqual(await result.json(), closed);
    assert.deepEqual(await (await get(alice, chat.id)).json(), closed);
    assert.deepEqual(await list(alice), []);
    assert.deepEqual(await list(bob), []);
  });

  await t.test('chat creation accepts every supported mode and padding for each cipher', async () => {
    for (const cipher of ['rc5', 'rc6']) {
      for (const mode of ['ecb', 'cbc', 'pcbc', 'cfb', 'ofb', 'ctr', 'random-delta']) {
        const padded = ['ecb', 'cbc', 'pcbc'].includes(mode);
        for (const padding of padded ? ['zeros', 'ansi-x923', 'pkcs7', 'iso10126'] : [undefined]) {
          const response = await create(bob, alice.id, { cipher, mode, padding });
          assert.equal(response.status, 201);
          const chat = await response.json();
          assert.deepEqual(chat, {
            id: chat.id, creatorId: bob.id, contactId: alice.id, cipher, mode,
            padding: padding ?? null, status: 'open',
          });
          assert.equal((await close(bob, chat.id)).status, 200);
        }
      }
    }
  });

  await t.test('removing a contact prevents new chats but keeps existing chats open', async () => {
    const response = await create(alice, bob.id, settings);
    assert.equal(response.status, 201);
    const chat = await response.json();
    assert.equal((await api.request(bob, 'DELETE', `/contacts/${alice.id}`)).status, 204);
    assert.equal((await create(alice, bob.id, settings)).status, 403);
    assert.deepEqual(await list(alice), [chat]);
    assert.deepEqual(await list(bob), [chat]);
    assert.equal((await close(alice, chat.id)).status, 200);
  });
}
