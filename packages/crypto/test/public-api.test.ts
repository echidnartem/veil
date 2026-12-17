import {
  createBlockCipher,
  createKeyExchange,
  createPayloadDecryptor,
  createPayloadEncryptor,
  type BlockCipher,
  type CipherId,
  type CipherProfile,
  type KeyExchange,
  type KeyExchangeContext,
  type PayloadTransform,
} from '@veil/crypto';

const profiles = {
  rc5: { w: 32, r: 20, b: 16 },
  rc6: { w: 32, r: 20, b: 16 },
} satisfies Record<CipherId, CipherProfile>;

const key = new Uint8Array(profiles.rc5.b);
const cipher: BlockCipher = createBlockCipher('rc5', key, profiles.rc5);
createBlockCipher('rc6', key);

// @ts-expect-error Only supported cipher IDs are accepted.
createBlockCipher('aes', key);

const block = new Uint8Array(cipher.blockSize);
const encrypted: Uint8Array<ArrayBuffer> = cipher.encryptBlock(block);
const decrypted: Uint8Array<ArrayBuffer> = cipher.decryptBlock(encrypted);

// @ts-expect-error Block operations require bytes.
cipher.encryptBlock('plaintext');

// @ts-expect-error The block size is read-only.
cipher.blockSize = decrypted.length;

// @ts-expect-error The core accepts only 32-bit and 64-bit word sizes.
const invalidProfile: CipherProfile = { ...profiles.rc5, w: 16 };

const encryptor: PayloadTransform = createPayloadEncryptor(cipher, { mode: 'ctr', iv: block });
const chunk: Uint8Array<ArrayBuffer> = encryptor.update(block);
const decryptor: PayloadTransform = createPayloadDecryptor(
  cipher,
  { mode: 'ecb', padding: 'zeros' },
  (firstBlock) => firstBlock[0],
);
const tail: Uint8Array<ArrayBuffer> = decryptor.final();

// @ts-expect-error Incremental operations accept byte chunks.
encryptor.update('plaintext');

// @ts-expect-error CBC requires padding.
createPayloadDecryptor(cipher, { mode: 'cbc', iv: block });

// @ts-expect-error CTR does not accept padding.
createPayloadEncryptor(cipher, { mode: 'ctr', iv: block, padding: 'pkcs7' });

declare const context: KeyExchangeContext;
const exchange: KeyExchange = createKeyExchange();
const publicValue: string = exchange.publicValue;
declare const peer: KeyExchange;
const chatKey: Promise<Uint8Array<ArrayBuffer>> = exchange.deriveKey(peer.publicValue, context);
exchange.destroy();

// @ts-expect-error A private exponent is never part of the public API.
exchange.privateValue;

// @ts-expect-error Derivation requires the chat and participant context.
exchange.deriveKey(publicValue);
