// ---------------------------------------------------------------------------
// novaxlogistics.com/sb/*  ->  https://rhzunbzbdzicajqtohwp.supabase.co/*
//
// Why this exists (4 Dec 2026): a merchant (Thriv) could open the website on
// his 4G but sign-in sat on "Signing in…" forever, on two different iPhones.
// Supabase's logs showed not a single request from either phone (not even the
// CORS preflight), while 100s of other iPhones reached it the same hour and the
// same page signed in at once on a simulator. His network loads
// novaxlogistics.com (Cloudflare) but cannot reach *.supabase.co.
//
// Pages load nv-sbroute.js, which probes supabase.co once per tab and only
// sends traffic here when the direct route is dead. So normal visitors never
// touch this Worker and the free plan's 100k requests/day is not at risk.
//
// Rules:
//   - only the five Supabase API prefixes are forwarded; anything else 404s
//   - method, headers and the raw body pass straight through
//   - WebSocket upgrades (realtime) pass through too
//   - redirects are not followed (auth redirects belong to the browser)
// ---------------------------------------------------------------------------

const UPSTREAM = "https://rhzunbzbdzicajqtohwp.supabase.co";
const ALLOWED = /^\/(auth|rest|storage|functions|realtime)\/v1(\/|$)/;

const DROP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "content-length",
  "cookie", // the site's own cookies are none of Supabase's business
]);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/sb(?=\/|$)/, "") || "/";

    if (path === "/__health") {
      return new Response("ok", { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
    }
    if (!ALLOWED.test(path)) {
      return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    }

    const target = UPSTREAM + path + url.search;
    const isWs = (request.headers.get("upgrade") || "").toLowerCase() === "websocket";

    if (isWs) {
      // Workers proxy a WebSocket when the upstream fetch carries the Upgrade
      // header; the 101 response (with its webSocket) is returned as-is.
      return fetch(target, request);
    }

    const headers = new Headers();
    for (const [k, v] of request.headers) {
      if (!DROP_REQUEST_HEADERS.has(k.toLowerCase())) headers.set(k, v);
    }
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", "https");

    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers,
        body: hasBody ? request.body : undefined,
        redirect: "manual",
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ message: "Upstream unreachable", detail: String((err && err.message) || err) }),
        { status: 502, headers: { "Content-Type": "application/json" } },
      );
    }

    const out = new Headers(upstream.headers);
    out.delete("set-cookie"); // Supabase's bot cookie is for supabase.co, not our domain
    out.set("Cache-Control", out.get("Cache-Control") || "no-store");
    out.set("X-NovaX-Route", "sb-proxy");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: out,
    });
  },
};
