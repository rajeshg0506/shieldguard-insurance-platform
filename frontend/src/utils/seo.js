import { useEffect } from "react";

let cachedSeoConfig = null;
let seoConfigPromise = null;

async function loadSeoConfig() {
  if (cachedSeoConfig) return cachedSeoConfig;
  if (!seoConfigPromise) {
    seoConfigPromise = fetch("/api/public/seo-config", { credentials: "omit" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        cachedSeoConfig = body?.data || {
          publicBaseUrl: window.location.origin,
          allowIndexing: false,
        };
        return cachedSeoConfig;
      })
      .catch(() => {
        cachedSeoConfig = {
          publicBaseUrl: window.location.origin,
          allowIndexing: false,
        };
        return cachedSeoConfig;
      });
  }
  return seoConfigPromise;
}

function setMetaTag(name, content) {
  let tag = document.querySelector(`meta[name="${name}"]`);
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute("name", name);
    document.head.appendChild(tag);
  }
  tag.setAttribute("content", content);
}

function setCanonicalLink(href) {
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement("link");
    link.setAttribute("rel", "canonical");
    document.head.appendChild(link);
  }
  link.setAttribute("href", href);
}

export function useSeoMeta(title, description, canonicalPath = null) {
  useEffect(() => {
    if (title) document.title = title;
    if (description) setMetaTag("description", description);

    let active = true;
    loadSeoConfig().then((cfg) => {
      if (!active) return;
      setMetaTag("robots", cfg.allowIndexing ? "index, follow" : "noindex, nofollow");
      const base = String(cfg.publicBaseUrl || window.location.origin).replace(/\/+$/, "");
      const pathPart = canonicalPath ?? window.location.pathname;
      const normalized = pathPart.startsWith("/") ? pathPart : `/${pathPart}`;
      setCanonicalLink(`${base}${normalized}`);
    });
    return () => {
      active = false;
    };
  }, [title, description, canonicalPath]);
}
