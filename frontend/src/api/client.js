const API_BASE = import.meta.env.VITE_API_BASE_URL || "/api";
const TOKEN_KEY = "shieldguard_token";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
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

async function request(path, options = {}) {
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

  const token = getToken();
  const isFormData = body instanceof FormData;

  const finalHeaders = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };

  try {
    const res = await fetch(`${API_BASE}${path}${buildQueryString(query)}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
      signal: controller.signal,
    });

    const contentType = res.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await res.json().catch(() => null)
      : null;

    if (!res.ok) {
      if (res.status === 401 && !skipAuthRedirect && token) {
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
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}${buildQueryString(query)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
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
