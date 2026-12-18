/**
 * Cloudflare Worker / Pages Function: /api/market
 *
 * Hardened, read-only public market-data proxy for VestLedger (Pyodide edition).
 * Only proxies four allow-listed public endpoints (Yahoo Finance chart/search
 * and SEC EDGAR tickers/submissions) so browser-side Python can fetch prices
 * and issuer HQ addresses without CORS errors.
 *
 * Security controls:
 *  - No arbitrary ?url= parameter (strict structured ?source= allow-list)
 *  - Strict regex validation on ticker, cik, and search query
 *  - Server-computed UTC day bucket (ignores client period2 & no ?refresh=1 bypass)
 *  - Same-origin check (defense-in-depth) + per-IP Cloudflare Workers Rate Limiting (100 req/min)
 *  - Edge caching via Cloudflare caches.default to protect upstream quotas
 *  - Streaming 10 MB size cap, upstream Content-Type check, generic errors, and HSTS
 */

const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,9}$/;
const CIK_RE = /^\d{1,10}$/;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

const YAHOO_HOST = "query1.finance.yahoo.com";
const SEC_WWW_HOST = "www.sec.gov";
const SEC_DATA_HOST = "data.sec.gov";

const DEFAULT_SEC_UA = "VestLedger web-tool vestledger@example.com";
const DEFAULT_YAHOO_UA = "Mozilla/5.0 (compatible; VestLedger/1.0)";

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
};

function jsonError(message, status, extraHeaders) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(extraHeaders || {})
    }
  });
}

function isLocalDevHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function isSameOriginRequest(request) {
  const reqUrl = new URL(request.url);
  const reqOrigin = reqUrl.origin;

  const secFetchSite = (request.headers.get("Sec-Fetch-Site") || "").toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin") {
    return false;
  }

  const origin = request.headers.get("Origin");
  if (origin) {
    return origin === reqOrigin;
  }

  const referer = request.headers.get("Referer");
  if (referer) {
    try {
      return new URL(referer).origin === reqOrigin;
    } catch (_) {
      return false;
    }
  }

  if (secFetchSite === "same-origin") {
    return true;
  }
  return isLocalDevHost(reqUrl.hostname);
}

async function readBoundedBody(upstream, maxBytes) {
  if (!upstream.body || typeof upstream.body.getReader !== "function") {
    const buf = await upstream.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      return null;
    }
    return new Uint8Array(buf);
  }

  const reader = upstream.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function buildUpstreamSpec(params, env) {
  const source = (params.get("source") || "").trim();
  const secUa = (env && env.SEC_USER_AGENT) || DEFAULT_SEC_UA;

  if (source === "yahoo_chart") {
    const ticker = (params.get("ticker") || "").trim().toUpperCase();
    if (!TICKER_RE.test(ticker) || ticker.includes("..")) {
      return { error: "Invalid ticker format.", status: 400 };
    }
    const nowSec = Math.floor(Date.now() / 1000) + 86400;
    const dayBucket = Math.floor(nowSec / 86400) * 86400;
    const url =
      `https://${YAHOO_HOST}/v8/finance/chart/${encodeURIComponent(ticker)}` +
      `?period1=946684800&period2=${dayBucket}&interval=1d`;
    return {
      url,
      cacheKey: `https://vestledger.cache/yahoo_chart/${encodeURIComponent(ticker)}/${dayBucket}`,
      ttlSeconds: 43200, // 12 hours
      userAgent: DEFAULT_YAHOO_UA
    };
  }

  if (source === "yahoo_search") {
    const q = (params.get("q") || "").replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!q || q.length > 80) {
      return { error: "Invalid search query.", status: 400 };
    }
    const url =
      `https://${YAHOO_HOST}/v1/finance/search?q=${encodeURIComponent(q)}` +
      "&quotesCount=10&newsCount=0";
    return {
      url,
      cacheKey: `https://vestledger.cache/yahoo_search/${encodeURIComponent(q.toLowerCase())}`,
      ttlSeconds: 86400, // 24 hours
      userAgent: DEFAULT_YAHOO_UA
    };
  }

  if (source === "sec_tickers") {
    const url = `https://${SEC_WWW_HOST}/files/company_tickers.json`;
    return {
      url,
      cacheKey: "https://vestledger.cache/sec_tickers/v1",
      ttlSeconds: 604800, // 7 days
      userAgent: secUa
    };
  }

  if (source === "sec_submissions") {
    const rawCik = (params.get("cik") || "").trim();
    if (!CIK_RE.test(rawCik)) {
      return { error: "Invalid CIK format.", status: 400 };
    }
    const cik = rawCik.padStart(10, "0");
    const url = `https://${SEC_DATA_HOST}/submissions/CIK${cik}.json`;
    return {
      url,
      cacheKey: `https://vestledger.cache/sec_submissions/${cik}`,
      ttlSeconds: 604800, // 7 days
      userAgent: secUa
    };
  }

  return { error: "Unsupported market data source.", status: 400 };
}

export async function onRequestGet(context) {
  const { request, env } = context;

  if (!isSameOriginRequest(request)) {
    return jsonError("Cross-origin or unauthorized requests are not allowed.", 403);
  }

  // Per-IP rate limiting via Cloudflare Workers Rate Limiting binding (100 req / 60s)
  if (env && env.MARKET_RATE_LIMITER && typeof env.MARKET_RATE_LIMITER.limit === "function") {
    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    let success = true;
    try {
      ({ success } = await env.MARKET_RATE_LIMITER.limit({ key: `market:${clientIp}` }));
    } catch (_) {
      // Fail open: a rate-limiter outage must not break price lookups.
      success = true;
    }
    if (!success) {
      return jsonError("Rate limit exceeded. Please retry shortly.", 429, { "Retry-After": "60" });
    }
  }

  const reqUrl = new URL(request.url);
  const spec = buildUpstreamSpec(reqUrl.searchParams, env);
  if (spec.error) {
    return jsonError(spec.error, spec.status || 400);
  }

  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheReq = new Request(spec.cacheKey, { method: "GET" });

  if (cache) {
    const cached = await cache.match(cacheReq);
    if (cached) {
      return cached;
    }
  }

  let upstream;
  try {
    upstream = await fetch(spec.url, {
      method: "GET",
      headers: {
        "User-Agent": spec.userAgent,
        Accept: "application/json, text/plain;q=0.9"
      },
      cf: {
        cacheTtl: spec.ttlSeconds,
        cacheEverything: true
      }
    });
  } catch (_) {
    return jsonError("Upstream market data service unavailable.", 502);
  }

  if (!upstream.ok) {
    return jsonError("Upstream market data service unavailable.", 502);
  }

  const upstreamType = (upstream.headers.get("Content-Type") || "").toLowerCase();
  if (!upstreamType || (!upstreamType.includes("json") && !upstreamType.includes("text/plain"))) {
    return jsonError("Upstream market data service unavailable.", 502);
  }

  const contentLength = Number(upstream.headers.get("Content-Length") || "0");
  if (contentLength > MAX_RESPONSE_BYTES) {
    return jsonError("Upstream response exceeded size limit.", 502);
  }

  const body = await readBoundedBody(upstream, MAX_RESPONSE_BYTES);
  if (!body) {
    return jsonError("Upstream response exceeded size limit.", 502);
  }

  const response = new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=3600, s-maxage=${spec.ttlSeconds}`
    }
  });

  if (cache) {
    context.waitUntil(cache.put(cacheReq, response.clone()));
  }

  return response;
}
