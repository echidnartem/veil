import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const password = 'a long test password';

export async function testAuthentication(t, baseUrl, pool, limiter) {
  function post(action, body, headers = {}) {
    return fetch(new URL(`/auth/${action}`, baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  function me(cookie) {
    return fetch(new URL('/auth/me', baseUrl), { headers: cookie ? { cookie } : {} });
  }

  async function signIn(login) {
    const created = await post('register', { login, password });
    assert.equal(created.status, 201);
    const user = await created.json();
    const response = await post('login', { login, password });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), user);
    const header = response.headers.get('set-cookie');
    assert.match(header, /^veil_session=[A-Za-z0-9_-]+;/);
    for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=28800']) {
      assert.ok(header.split('; ').includes(attribute), `Missing ${attribute}`);
    }
    return { user, cookie: header.split(';')[0] };
  }

  await t.test('concurrent registrations enforce unique logins and store a password hash', async () => {
    const responses = await Promise.all([' Alice ', 'alice'].map((login) =>
      post('register', { login, password }),
    ));
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
    const { rows } = await pool.query(
      'SELECT id, login, password_hash FROM veil.users WHERE login = $1', ['alice'],
    );
    assert.equal(rows.length, 1);
    assert.match(rows[0].password_hash, /^scrypt\$/);
    assert.ok(!rows[0].password_hash.includes(password));
    const created = responses.find((response) => response.status === 201);
    assert.deepEqual(await created.json(), { id: rows[0].id, login: 'alice' });
  });

  await t.test('invalid registration fields are rejected', async () => {
    for (const body of [
      { login: 'ab', password },
      { login: 'bob', password: 'too short' },
      { login: 'bob', password: 'x'.repeat(129) },
      { login: 'bob', password: 123 },
    ]) {
      assert.equal((await post('register', body)).status, 400);
    }
    const form = await post('register', {}, { 'Content-Type': 'application/x-www-form-urlencoded' });
    assert.equal(form.status, 415);
  });

  await t.test('wrong passwords and unknown users get the same unauthorized response', async () => {
    const created = await post('register', { login: 'carol', password });
    assert.equal(created.status, 201);
    const wrong = await post('login', { login: 'carol', password: 'incorrect password' });
    const unknown = await post('login', { login: 'unknown', password });
    for (const response of [wrong, unknown]) {
      assert.equal(response.status, 401);
      assert.equal(response.headers.has('set-cookie'), false);
    }
    assert.deepEqual(await wrong.json(), await unknown.json());
  });

  await t.test('protected requests require a valid session and logout revokes it', async () => {
    for (const cookie of [undefined, 'veil_session=invalid', `veil_session=${'a'.repeat(43)}`]) {
      assert.equal((await me(cookie)).status, 401);
    }
    const { user, cookie } = await signIn('dana');
    const token = cookie.split('=')[1];
    const { rows } = await pool.query('SELECT token_hash FROM veil.sessions WHERE user_id = $1', [user.id]);
    assert.deepEqual(rows, [{ token_hash: createHash('sha256').update(token).digest() }]);

    const foreign = await post('logout', undefined, { cookie, origin: 'https://foreign.example' });
    assert.equal(foreign.status, 403);
    const current = await me(cookie);
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), user);

    const logout = await post('logout', undefined, { cookie });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie'), /^veil_session=;/);
    assert.equal((await me(cookie)).status, 401);
  });

  await t.test('a session expires on the server even when the client keeps its cookie', async () => {
    const { user, cookie } = await signIn('eve');
    const result = await pool.query(
      "UPDATE veil.sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [user.id],
    );
    assert.equal(result.rowCount, 1);
    assert.equal((await me(cookie)).status, 401);
  });

  await t.test('signing in again rotates only the presented session', async () => {
    const { user, cookie } = await signIn('Даша');
    const credentials = { login: '  ДАША ', password };
    const other = await post('login', credentials);
    assert.equal(other.status, 200);
    const otherCookie = other.headers.get('set-cookie').split(';')[0];
    const renewed = await post('login', credentials, { cookie, origin: 'https://veil.example' });
    assert.equal(renewed.status, 200);
    const replacement = renewed.headers.get('set-cookie').split(';')[0];
    assert.notEqual(replacement, cookie);
    assert.equal((await me(cookie)).status, 401);
    for (const active of [replacement, otherCookie]) {
      assert.deepEqual(await (await me(active)).json(), user);
    }
  });

  await t.test('two tabs can rotate the same session only once', async () => {
    const { user, cookie } = await signIn('frank');
    const credentials = { login: user.login, password };
    const other = await post('login', credentials);
    assert.equal(other.status, 200);
    const otherCookie = other.headers.get('set-cookie').split(';')[0];
    const responses = await Promise.all([
      post('login', credentials, { cookie }),
      post('login', credentials, { cookie }),
    ]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    const winner = responses.find((response) => response.status === 200);
    const conflict = responses.find((response) => response.status === 409);
    assert.equal(conflict.headers.has('set-cookie'), false);
    const replacement = winner.headers.get('set-cookie').split(';')[0];
    assert.equal((await me(cookie)).status, 401);
    assert.equal((await me(replacement)).status, 200);
    assert.equal((await post('logout', undefined, { cookie: replacement })).status, 204);
    assert.equal((await me(otherCookie)).status, 200);
    const { rowCount } = await pool.query('SELECT 1 FROM veil.sessions WHERE user_id = $1', [user.id]);
    assert.equal(rowCount, 1);
  });

  await t.test('an expired replacement does not block sign-in with a stale cookie', async () => {
    const { user, cookie } = await signIn('helen');
    const credentials = { login: user.login, password };
    assert.equal((await post('login', credentials, { cookie })).status, 200);
    await pool.query("UPDATE veil.sessions SET expires_at = now() WHERE user_id = $1", [user.id]);
    const retry = await post('login', credentials, { cookie });
    assert.equal(retry.status, 200);
    const replacement = retry.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await (await me(replacement)).json(), user);
  });

  await t.test('login and registration share a normalized limit without blocking logout', async () => {
    const { cookie } = await signIn('grace');
    // Registration and sign-in already used two attempts.
    for (let i = 0; i < 8; i++) limiter.check('192.0.2.1', 'grace');
    for (const action of ['login', 'register']) {
      const response = await post(action, { login: '  GRACE ', password }, { cookie });
      assert.equal(response.status, 429);
      assert.equal(response.headers.has('set-cookie'), false);
    }
    assert.equal((await me(cookie)).status, 200);
    assert.equal((await post('logout', undefined, { cookie })).status, 204);
  });
}
