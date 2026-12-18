/**
 * Helper fetch terpusat untuk API dashboard.
 * Admin token disimpan di sessionStorage (hilang saat tab ditutup),
 * tidak pernah di localStorage. 401 mengembalikan user ke layar login.
 */
const TOKEN_KEY = 'ai_live_admin_token';
export const AUTH_REQUIRED_EVENT = 'ai-live-auth-required';

export function getAdminToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setAdminToken(token: string): void {
  try {
    if (token.trim()) sessionStorage.setItem(TOKEN_KEY, token.trim());
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function clearAdminToken(): void {
  setAdminToken('');
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  const token = getAdminToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(input, { ...init, headers });
  if (res.status === 401) {
    clearAdminToken();
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
  return res;
}
