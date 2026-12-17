import { BadRequestException } from '@nestjs/common';

// Only the public settings cross the server boundary. The cipher runs on the client.
const paddedModes = ['ecb', 'cbc', 'pcbc'] as const;
const unpaddedModes = ['cfb', 'ofb', 'ctr', 'random-delta'] as const;
const schemes = ['zeros', 'ansi-x923', 'pkcs7', 'iso10126'] as const;

export interface ChatSettings {
  cipher: 'rc5' | 'rc6';
  mode: typeof paddedModes[number] | typeof unpaddedModes[number];
  padding: typeof schemes[number] | null;
}

export function parseChatSettings({ cipher, mode, padding }: Record<string, unknown>): ChatSettings {
  if (cipher !== 'rc5' && cipher !== 'rc6') {
    throw new BadRequestException('Unsupported chat cipher');
  }

  const padded = paddedModes.find((value) => value === mode);
  if (padded) {
    const scheme = schemes.find((value) => value === padding);
    if (!scheme) throw new BadRequestException(`${padded} requires a supported padding scheme`);
    return { cipher, mode: padded, padding: scheme };
  }

  const unpadded = unpaddedModes.find((value) => value === mode);
  if (!unpadded) throw new BadRequestException('Unsupported chat mode');
  if (padding !== undefined) throw new BadRequestException(`${unpadded} does not accept padding`);
  return { cipher, mode: unpadded, padding: null };
}
