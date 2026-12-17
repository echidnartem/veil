import { BadRequestException } from '@nestjs/common';

export function normalizeLogin(value: string): string {
  const login = value.trim().toLowerCase().normalize('NFC');
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,31}$/u.test(login)) {
    throw new BadRequestException('Invalid login');
  }
  return login;
}
