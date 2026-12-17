import assert from 'node:assert/strict';

import { testChatConnections } from './chat-connections.mjs';
import { testChats } from './chats.mjs';
import { testContacts } from './contacts.mjs';
import { testTransfers } from './transfers.mjs';

const password = 'a long test password';

export async function testMessaging(t, baseUrl, pool) {
  function request(actor, method, path, body, origin = 'https://veil.example') {
    const headers = { origin };
    if (actor) headers.cookie = actor.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(new URL(path, baseUrl), { method, headers, body: JSON.stringify(body) });
  }

  async function signIn(login, actor = null) {
    const response = await request(actor, 'POST', '/auth/login', { login, password });
    assert.equal(response.status, 200);
    const user = await response.json();
    const cookie = response.headers.get('set-cookie').split(';')[0];
    return { ...user, cookie };
  }

  async function register(login) {
    const response = await request(null, 'POST', '/auth/register', { login, password });
    assert.equal(response.status, 201);
    return signIn(login);
  }

  const api = { baseUrl, request, signIn };
  const alice = await register('chat-alice');
  const bob = await register('chat-bob');
  const outsider = await register('chat-outsider');

  await t.test('contact and chat requests reject a foreign origin even with a valid cookie', async () => {
    const origin = 'https://foreign.example';
    const contact = await request(alice, 'POST', '/contacts/requests', { login: bob.login }, origin);
    assert.equal(contact.status, 403);
    const chats = await request(alice, 'GET', '/chats', undefined, origin);
    assert.equal(chats.status, 403);
  });

  await testContacts(t, api, alice, bob, outsider);

  async function addContact() {
    const sent = await request(alice, 'POST', '/contacts/requests', { login: bob.login });
    assert.equal(sent.status, 201);
    const { id } = await sent.json();
    const accepted = await request(bob, 'POST', `/contacts/requests/${id}/accept`);
    assert.equal(accepted.status, 204);
  }

  await addContact();
  await testChats(t, api, alice, bob, outsider);
  await addContact();
  await testTransfers(t, api, alice, bob, outsider);
  await testChatConnections(t, api, alice, bob, outsider, pool);
}
