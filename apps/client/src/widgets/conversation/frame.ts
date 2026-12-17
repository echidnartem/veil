import type { Content } from '../../entities/message';

const maxText = 64 * 1024;
const maxFile = 256 * 1024 * 1024;
const maxHeader = 4096;
const prefixBytes = 4;
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Zeros adds an eight-byte length. The largest block adds at most 16 padding bytes.
export const maxCiphertext = prefixBytes + maxHeader + maxFile + 8 + 16;

function validateFile(size: number, name: string, type: string) {
  if (size > maxFile) throw new RangeError('Attachments cannot exceed 256 MiB.');
  if (!name.trim() || name.length > 255 || name === '.' || name === '..' || /[\\/\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Invalid attachment name.');
  }
  if (type.length > 255 || /[^\x20-\x7e]/.test(type)) throw new Error('Invalid attachment type.');
}

export function encodeMessage(content: Content, id: string = crypto.randomUUID()) {
  let body: Blob;
  let attachment: { name: string; type: string } | undefined;
  if (content.kind === 'file') {
    body = content.file;
    const { name, type } = content.file;
    validateFile(body.size, name, type);
    attachment = { name, type };
  } else {
    if (content.text.length > maxText) throw new RangeError('Text messages cannot exceed 64 KiB.');
    body = new Blob([content.text]);
    if (body.size > maxText) throw new RangeError('Text messages cannot exceed 64 KiB.');
  }
  const header = { v: 1, id, kind: content.kind, size: body.size, ...attachment };
  const metadata = new Blob([JSON.stringify(header)]);
  if (metadata.size > maxHeader) throw new RangeError('Message header is too large.');
  const prefix = new ArrayBuffer(prefixBytes);
  new DataView(prefix).setUint32(0, metadata.size, false);
  return { id, frame: new Blob([prefix, metadata, body]) };
}

export async function decodeMessage(frame: Blob): Promise<{ id: string; content: Content }> {
  const prefix = await frame.slice(0, prefixBytes).arrayBuffer();
  const length = new DataView(prefix).getUint32(0, false);
  const offset = prefixBytes + length;
  if (!length || length > maxHeader || offset > frame.size) throw new Error('Invalid message header.');
  const bytes = await frame.slice(prefixBytes, offset).arrayBuffer();
  const header: Record<string, unknown> = JSON.parse(utf8.decode(bytes));
  if (!header || typeof header !== 'object') throw new Error('Invalid message header.');
  const { v, id, kind, size, name, type } = header;
  if (v !== 1 || typeof id !== 'string' || !uuid.test(id) || typeof size !== 'number'
    || size !== frame.size - offset) {
    throw new Error('Invalid message metadata.');
  }
  const body = frame.slice(offset);
  if (kind === 'text' && Object.keys(header).length === 4 && size <= maxText) {
    const text = utf8.decode(await body.arrayBuffer());
    return { id, content: { kind, text } };
  }
  if (kind !== 'file' || Object.keys(header).length !== 6 || typeof name !== 'string' || typeof type !== 'string') {
    throw new Error('Invalid attachment metadata.');
  }
  validateFile(size, name, type);
  return { id, content: { kind, file: new File([body], name, { type }) } };
}
