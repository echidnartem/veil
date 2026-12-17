import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const parameters = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const prefix = ['scrypt', parameters.N, parameters.r, parameters.p].join('$');
const saltBytes = 16;
const hashBytes = 32;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, hashBytes, parameters, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltBytes);
  const hash = await derive(password, salt);
  return [prefix, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored?: string): Promise<boolean> {
  // Unknown users still incur the same scrypt cost as a wrong password.
  const fields = stored?.split('$');
  if (!fields || fields.length !== 6 || fields.slice(0, 4).join('$') !== prefix) {
    await derive(password, Buffer.alloc(saltBytes));
    return false;
  }
  const salt = Buffer.from(fields[4], 'base64url');
  const expected = Buffer.from(fields[5], 'base64url');
  if (salt.length !== saltBytes || expected.length !== hashBytes) return false;
  return timingSafeEqual(expected, await derive(password, salt));
}
