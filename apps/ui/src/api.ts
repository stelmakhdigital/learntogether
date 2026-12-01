// The only door to the server. Token lives in sessionStorage: dev links carry
// it in the query, the desktop shell injects it into the window URL.
const TOKEN_KEY = "lth.token";

export function readTokenFromUrl(): void {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (token !== null) {
    sessionStorage.setItem(TOKEN_KEY, token);
    url.searchParams.delete("token");
    window.history.replaceState(null, "", url);
  }
}

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`сервер ответил ${status}`);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = sessionStorage.getItem(TOKEN_KEY) ?? "";
  const response = await fetch(path, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new ApiError(response.status);
  return (await response.json()) as T;
}

export type SessionRow = { id: string; title: string; created_at: string };

export const api = {
  sessions: (): Promise<SessionRow[]> => request("GET", "/v1/sessions"),
  createSession: (title: string): Promise<{ id: string }> => request("POST", "/v1/sessions", { title }),
};
