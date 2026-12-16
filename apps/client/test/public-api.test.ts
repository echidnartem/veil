import { decryptFile, encryptFile, type FileCryptoOptions } from '../src/features/file-crypto';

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
