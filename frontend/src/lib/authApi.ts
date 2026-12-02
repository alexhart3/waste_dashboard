export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000").replace(/\/+$/, "");
export const SESSION_STORAGE_KEY = "waste-dashboard-session";
export type AdminSession = { token: string; username: string; expiresAt: number };
export class SignInRequiredError extends Error {}
export class ServerOfflineError extends Error {}

// Bound connection attempts so an unresponsive backend doesn't trap the login screen.
export async function fetchBackend(path: string, options: RequestInit = {}, timeoutMs = 8_000): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
        const response = await fetch(`${API_BASE_URL}${path}`, { ...options, signal });
        return response;
    } catch (error) {
        if (options.signal?.aborted) throw error;
        if (error instanceof TypeError || timeout.aborted) throw new ServerOfflineError("Server offline");
        throw error;
    }
}

export async function signIn(username: string, password: string, signal?: AbortSignal): Promise<AdminSession> {
    const response = await fetchBackend("/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
        cache: "no-store",
        signal,
    });
    if (response.status === 401) throw new SignInRequiredError("Incorrect username or password. Please try again.");
    if (response.status >= 500) throw new ServerOfflineError("Server unavailable");
    if (!response.ok) throw new Error("Couldn’t sign in. Please try again in a moment.");
    return response.json();
}

export async function restoreSession(token: string, signal: AbortSignal): Promise<AdminSession> {
    // Demo and legacy offline markers are never backend authorization tokens.
    if (token.startsWith("demo-admin:") || token.startsWith("offline-admin:")) throw new SignInRequiredError("Please sign in to load server data.");
    const response = await fetchBackend("/auth/session", {
        headers: { Authorization: `Bearer ${token}` }, signal, cache: "no-store",
    });
    if (response.status === 401) throw new SignInRequiredError("Your session has ended. Please sign in again.");
    if (response.status >= 500) throw new ServerOfflineError("Server unavailable");
    if (!response.ok) throw new Error("Couldn’t check your saved sign-in. Please try again.");
    return { ...await response.json(), token };
}
