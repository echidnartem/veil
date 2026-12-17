import { bindChatSession, type Chat } from '../src/features/chat-session';
import { decryptFile, encryptFile, type FileCryptoOptions } from '../src/features/file-crypto';

declare const socket: WebSocket;
declare const chat: Chat;
declare const onKeyChange: (key: Uint8Array<ArrayBuffer> | null) => void;

const dispose: () => void = bindChatSession(socket, chat, chat.creatorId, onKeyChange);
dispose();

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
