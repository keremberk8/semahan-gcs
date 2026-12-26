export const BACKEND_URL_STORAGE_KEY = "semahan_backend_url";
export const TEAM_PIN_STORAGE_KEY = "semahan_team_pin";

export const DEFAULT_BACKEND_HTTP_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL?.trim().replace(/\/+$/, "") ||
  "http://127.0.0.1:8000";

function normalizeBackendUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  if (/^ws:\/\//i.test(trimmed)) {
    trimmed = "http://" + trimmed.slice(5);
  } else if (/^wss:\/\//i.test(trimmed)) {
    trimmed = "https://" + trimmed.slice(6);
  } else if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  return trimmed.replace(/\/+$/, "");
}

export function getCustomBackendUrl(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return normalizeBackendUrl(window.localStorage.getItem(BACKEND_URL_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function setCustomBackendUrl(url: string | null): string | null {
  if (typeof window === "undefined") return null;
  const normalized = normalizeBackendUrl(url);
  try {
    if (normalized) {
      window.localStorage.setItem(BACKEND_URL_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(BACKEND_URL_STORAGE_KEY);
    }
  } catch {
    // depolama kapalı olabilir (gizli sekme vb.)
  }
  return normalized;
}

export function getTeamPin(): string {
  if (typeof window === "undefined") return "";
  try {
    return (window.localStorage.getItem(TEAM_PIN_STORAGE_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

export function setTeamPin(pin: string | null): string | null {
  if (typeof window === "undefined") return null;
  const cleaned = (pin ?? "").trim();
  try {
    if (cleaned) {
      window.localStorage.setItem(TEAM_PIN_STORAGE_KEY, cleaned);
    } else {
      window.localStorage.removeItem(TEAM_PIN_STORAGE_KEY);
    }
  } catch {
    // depolama kapalı olabilir (gizli sekme vb.)
  }
  return cleaned || null;
}

export function getBackendHttpUrl(): string {
  const custom = getCustomBackendUrl();
  if (custom) return custom;
  const envUrl = process.env.NEXT_PUBLIC_BACKEND_URL?.trim().replace(/\/+$/, "");
  if (envUrl) return envUrl;
  if (typeof window !== "undefined" && window.location.hostname) {
    return `http://${window.location.hostname}:8000`;
  }
  return DEFAULT_BACKEND_HTTP_URL;
}

export function getBackendWsUrl(): string {
  return getBackendHttpUrl().replace(/^http/i, "ws") + "/ws";
}

export async function apiFetch(
  path: string,
  init?: RequestInit
): Promise<Response> {
  const url = /^https?:\/\//i.test(path)
    ? path
    : `${getBackendHttpUrl()}${path.startsWith("/") ? path : `/${path}`}`;
  const headers = new Headers(init?.headers);
  const pin = getTeamPin();
  if (pin && !headers.has("X-Team-Pin")) {
    headers.set("X-Team-Pin", pin);
  }
  return fetch(url, { ...init, headers });
}

export const DEFAULT_HOME = {
  latitude: 39.7825,
  longitude: 32.8012,
};
