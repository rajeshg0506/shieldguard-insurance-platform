const ACCESS_COOKIE_NAME = "sg_access";
const REFRESH_COOKIE_NAME = "sg_refresh";
const CSRF_COOKIE_NAME = "sg_csrf";

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const pair of String(cookieHeader).split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function buildCookieOptions({ httpOnly = true, secure = false, sameSite = "Lax", path = "/", maxAgeMs } = {}) {
  const opts = {
    httpOnly,
    secure,
    sameSite,
    path,
  };
  if (maxAgeMs !== undefined) {
    opts.maxAge = maxAgeMs;
  }
  return opts;
}

function setAuthCookies(res, { accessToken, refreshToken, csrfToken, secure, accessMaxAgeMs = 15 * 60 * 1000, refreshMaxAgeMs = 7 * 24 * 60 * 60 * 1000 }) {
  res.cookie(
    ACCESS_COOKIE_NAME,
    accessToken,
    buildCookieOptions({ httpOnly: true, secure, sameSite: "Lax", path: "/", maxAgeMs: accessMaxAgeMs })
  );
  res.cookie(
    REFRESH_COOKIE_NAME,
    refreshToken,
    buildCookieOptions({ httpOnly: true, secure, sameSite: "Lax", path: "/api/auth", maxAgeMs: refreshMaxAgeMs })
  );
  res.cookie(
    CSRF_COOKIE_NAME,
    csrfToken,
    buildCookieOptions({ httpOnly: false, secure, sameSite: "Lax", path: "/", maxAgeMs: refreshMaxAgeMs })
  );
}

function clearAuthCookies(res, { secure = false } = {}) {
  res.clearCookie(ACCESS_COOKIE_NAME, buildCookieOptions({ httpOnly: true, secure, sameSite: "Lax", path: "/" }));
  res.clearCookie(REFRESH_COOKIE_NAME, buildCookieOptions({ httpOnly: true, secure, sameSite: "Lax", path: "/api/auth" }));
  res.clearCookie(CSRF_COOKIE_NAME, buildCookieOptions({ httpOnly: false, secure, sameSite: "Lax", path: "/" }));
}

module.exports = {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  parseCookies,
  setAuthCookies,
  clearAuthCookies,
};
