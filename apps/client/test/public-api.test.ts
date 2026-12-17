import { bindChatSession, type Chat } from '../src/features/chat-session';
import { bindCiphertextTransfer } from '../src/features/ciphertext-transfer';
import { decryptFile, encryptFile, type FileCryptoOptions } from '../src/features/file-crypto';

declare const socket: WebSocket;
declare const chat: Chat;
declare const onKeyChange: (key: Uint8Array<ArrayBuffer> | null) => void;

const dispose: () => void = bindChatSession(socket, chat, chat.creatorId, onKeyChange);
dispose();

declare const onReceive: (ciphertext: Blob, iv: Uint8Array<ArrayBuffer> | null) => void;
declare const onProgress: (processedBytes: number, totalBytes: number) => void;
declare const signal: AbortSignal;
declare const iv: Uint8Array | null;
declare const ciphertext: Blob;

const transfer = bindCiphertextTransfer(socket, chat, chat.creatorId, { onReceive, onProgress });
const sent: Promise<void> = transfer.send(ciphertext, iv, { signal, onProgress });
transfer.cancelIncoming();
transfer.dispose();

declare const file: File;
declare const options: FileCryptoOptions;
declare const destination: FileSystemWritableFileStream;

encryptFile(file, new WritableStream({
  write(bytes) { return destination.write(bytes); },
}), options);

const parts: BlobPart[] = [];
decryptFile(file, new WritableStream({
  write(bytes) { parts.push(bytes); },
}), options);
