import assert from 'node:assert/strict';

export async function testContacts(t, api, alice, bob, outsider) {
  const requests = '/contacts/requests';
  const user = ({ id, login }) => ({ id, login });
  const send = (actor, login) => api.request(actor, 'POST', requests, { login });
  const decide = (actor, id, action) => api.request(actor, 'POST', `${requests}/${id}/${action}`);
  const remove = (actor, contact) => api.request(actor, 'DELETE', `/contacts/${contact.id}`);

  async function list(actor, path = '/contacts') {
    const response = await api.request(actor, 'GET', path);
    assert.equal(response.status, 200);
    return response.json();
  }

  await t.test('contact operations require a session and a valid recipient', async () => {
    assert.equal((await api.request(null, 'GET', '/contacts')).status, 401);
    assert.equal((await send(null, bob.login)).status, 401);
    assert.equal((await send(alice, 42)).status, 400);
    assert.equal((await send(alice, '  ')).status, 400);
    assert.equal((await send(alice, alice.login)).status, 400);
    assert.equal((await send(alice, 'absent-user')).status, 404);
    assert.equal((await decide(alice, 'bad-id', 'accept')).status, 400);
  });

  await t.test('only the recipient can decide a request and rejection leaves no contacts', async () => {
    const response = await send(alice, ` ${bob.login.toUpperCase()} `);
    assert.equal(response.status, 201);
    const request = await response.json();
    assert.deepEqual(request, { id: request.id, sender: user(alice), recipient: user(bob) });
    assert.deepEqual(await list(alice, requests), [request]);
    assert.deepEqual(await list(bob, requests), [request]);
    assert.deepEqual(await list(outsider, requests), []);
    assert.equal((await remove(alice, bob)).status, 404);
    for (const actor of [alice, outsider]) {
      for (const action of ['accept', 'reject']) {
        assert.equal((await decide(actor, request.id, action)).status, 404);
      }
    }
    assert.equal((await decide(bob, request.id, 'reject')).status, 204);
    assert.equal((await decide(bob, request.id, 'accept')).status, 404);
    for (const actor of [alice, bob]) {
      assert.deepEqual(await list(actor, requests), []);
      assert.deepEqual(await list(actor), []);
    }
  });

  await t.test('opposite requests share one pair and removal updates both contact lists', async () => {
    const results = await Promise.all([send(alice, bob.login), send(bob, alice.login)]);
    assert.deepEqual(results.map((response) => response.status).sort(), [201, 409]);
    const request = await results.find((response) => response.status === 201).json();
    const recipient = request.recipient.id === bob.id ? bob : alice;
    assert.equal((await decide(recipient, request.id, 'accept')).status, 204);
    assert.equal((await decide(recipient, request.id, 'reject')).status, 404);
    assert.equal((await send(alice, bob.login)).status, 409);
    assert.equal((await remove(outsider, alice)).status, 404);
    assert.deepEqual(await list(alice, requests), []);
    assert.deepEqual(await list(bob, requests), []);
    assert.deepEqual(await list(alice), [user(bob)]);
    assert.deepEqual(await list(bob), [user(alice)]);
    assert.deepEqual(await list(outsider), []);
    assert.equal((await remove(alice, bob)).status, 204);
    assert.deepEqual(await list(alice), []);
    assert.deepEqual(await list(bob), []);
  });
}
