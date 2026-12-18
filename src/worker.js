/**
 * Cloudflare Worker entry point (Workers + Static Assets).
 *
 * Static files in ./public (including public/_headers) are served directly by
 * Cloudflare's edge asset layer at zero Worker invocation cost. Only /api/*
 * routes invoke this Worker (configured via run_worker_first in wrangler.toml).
 */
import { onRequestGet as handleMarketGet } from "../functions/api/market.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/market") {
      if (request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method not allowed." }), {
          status: 405,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Allow": "GET",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }
      return handleMarketGet({
        request,
        env,
        waitUntil: (promise) => ctx.waitUntil(promise)
      });
    }

    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  }
};
