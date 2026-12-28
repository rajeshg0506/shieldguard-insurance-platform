import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "../api/client";

const AuthContext = createContext(null);

function hasSessionHintCookie() {
  if (typeof document === "undefined") return false;
  return /(?:^|;\s*)sg_csrf=/.test(document.cookie || "");
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => hasSessionHintCookie());

  const logout = useCallback(async (callServer = true) => {
    if (callServer) {
      try {
        await api.post("/auth/logout", {}, { skipAuthRedirect: true });
      } catch {
        // Proceed with local sign-out even if server is unreachable.
      }
    }
    setUser(null);
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      await api.post("/auth/logout-all", {}, { skipAuthRedirect: true });
    } catch {
      // Proceed with local sign-out even if server is unreachable.
    }
    setUser(null);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const res = await api.get("/auth/me", undefined, { skipAuthRedirect: true });
      setUser(res.data);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hasSessionHintCookie()) {
      return undefined;
    }
    let cancelled = false;
    api
      .get("/auth/me", undefined, { skipAuthRedirect: true })
      .then((res) => {
        if (!cancelled) setUser(res.data);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
    };
    window.addEventListener("shieldguard:unauthorized", onUnauthorized);
    return () => window.removeEventListener("shieldguard:unauthorized", onUnauthorized);
  }, []);

  const login = useCallback(async (email, password) => {
    const res = await api.post("/auth/login", { email, password }, { skipAuthRedirect: true });
    if (res.data?.mfaRequired || res.data?.mfaEnrollmentRequired) {
      return res.data;
    }
    setUser(res.data.user);
    return res.data;
  }, []);

  const completeMfaLogin = useCallback((userData) => {
    setUser(userData);
  }, []);

  const register = useCallback(async (payload) => {
    const res = await api.post("/auth/register", payload, { skipAuthRedirect: true });
    return res;
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, loading, login, completeMfaLogin, register, logout, logoutAll, refreshUser }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
