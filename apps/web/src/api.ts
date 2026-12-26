export interface MeResponse {
  user: {
    id: string;
    name: string;
    mobileMasked: string;
    agencyId: string | null;
    roles: string[];
    clientId: string | null;
    clientScope: string[];
    managesTeam: boolean;
    language: string;
  };
  mfaRequired: boolean;
  mfaVerified: boolean;
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
    throw new Error(data.error?.message ?? `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}
