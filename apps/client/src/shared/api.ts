export interface User {
  id: string;
  login: string;
}

export interface ContactRequest {
  id: string;
  sender: User;
  recipient: User;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function errorText(error: unknown) {
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'Request timed out. Try again.';
  if (error instanceof TypeError) return 'Could not reach the server. Check your connection and try again.';
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export async function request<T = void>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path, {
    method, cache: 'no-store', signal: AbortSignal.timeout(12_000),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = response.status === 429 ? 'Too many attempts. Wait a minute and try again.'
      : response.status === 401 ? 'Incorrect login or password.'
      : response.status >= 500 || !result ? 'Server unavailable. Try again shortly.'
      : result.message || 'Request failed.';
    throw new ApiError(response.status, message);
  }
  return result;
}
