const API_BASE = import.meta.env.VITE_API_BASE_URL || "/api";
const CSRF_COOKIE_NAME = "sg_csrf";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

let refreshInFlight = null;

function readCookie(name) {
  const prefix = `${name}=`;
  const parts = String(document.cookie || "").split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return "";
}

export class ApiError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function buildQueryString(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([key, val]) => {
    if (val !== undefined && val !== null && val !== "") {
      qs.set(key, String(val));
    }
  });
  const str = qs.toString();
  return str ? `?${str}` : "";
}

async function trySilentRefresh() {
  if (!readCookie(CSRF_COOKIE_NAME)) return false;
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": readCookie(CSRF_COOKIE_NAME),
      },
      body: JSON.stringify({}),
    })
      .then(async (res) => {
        if (res.ok) return true;
        if (res.status === 409) {
          const body = await res.json().catch(() => null);
          if (body?.code === "REFRESH_RACE_RETRY") {
            // Winning tab just set fresh HttpOnly cookies; wait briefly and retry once.
            await new Promise((r) => setTimeout(r, 150));
            return true;
          }
        }
        return false;
      })
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

async function request(path, options = {}, isRetry = false) {
  const {
    method = "GET",
    body,
    query,
    timeoutMs = 15000,
    headers = {},
    skipAuthRedirect = false,
  } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const isFormData = body instanceof FormData;
  const csrfToken = !SAFE_METHODS.has(method.toUpperCase()) ? readCookie(CSRF_COOKIE_NAME) : "";

  const finalHeaders = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
    ...headers,
  };

  try {
    const res = await fetch(`${API_BASE}${path}${buildQueryString(query)}`, {
      method,
      credentials: "include",
      headers: finalHeaders,
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
      signal: controller.signal,
    });

    const contentType = res.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await res.json().catch(() => null)
      : null;

    if (!res.ok) {
      if (
        res.status === 401 &&
        !isRetry &&
        payload?.code === "TOKEN_EXPIRED" &&
        path !== "/auth/refresh" &&
        path !== "/auth/login"
      ) {
        const refreshed = await trySilentRefresh();
        if (refreshed) {
          return request(path, options, true);
        }
      }

      if (res.status === 401 && !skipAuthRedirect) {
        window.dispatchEvent(new CustomEvent("shieldguard:unauthorized"));
      }
      const fieldMsg = Array.isArray(payload?.details)
        ? payload.details.map((d) => `${d.field}: ${d.message}`).join(" • ")
        : null;
      throw new ApiError(
        fieldMsg || payload?.message || `Request failed (${res.status})`,
        res.status,
        payload?.code,
        payload?.details
      );
    }

    return payload;
  } catch (err) {
    if (err.name === "AbortError") {
      throw new ApiError("Request timed out. Please check your connection.", 408, "TIMEOUT");
    }
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      "Unable to reach the server. Please make sure the backend API is running.",
      0,
      "NETWORK_ERROR"
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadFile(path, fallbackName, query) {
  const res = await fetch(`${API_BASE}${path}${buildQueryString(query)}`, {
    credentials: "include",
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new ApiError(errBody?.message || "Failed to download file", res.status);
  }

  const disposition = res.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="?([^";]+)"?/i);
  const fileName = match?.[1] || fallbackName;

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const api = {
  get: (path, query, options = {}) => request(path, { ...options, method: "GET", query }),
  post: (path, body, options = {}) => request(path, { ...options, method: "POST", body }),
  put: (path, body, options = {}) => request(path, { ...options, method: "PUT", body }),
  patch: (path, body, options = {}) => request(path, { ...options, method: "PATCH", body }),
  del: (path, options = {}) => request(path, { ...options, method: "DELETE" }),
  upload: (path, formData) => request(path, { method: "POST", body: formData, timeoutMs: 30000 }),
  downloadFile,
};
