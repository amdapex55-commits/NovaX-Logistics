/* nv-sbroute.js — reach Supabase through novaxlogistics.com when supabase.co is unreachable.
 *
 * 4 Dec 2026: Thriv's 4G loaded the website but never reached
 * rhzunbzbdzicajqtohwp.supabase.co (zero requests in Supabase's logs from two
 * iPhones), so "Signing in…" spun forever. workers/sb-proxy forwards
 * novaxlogistics.com/sb/* to Supabase.
 *
 * How it decides, once per tab:
 *   1. probe  supabase.co/auth/v1/health        (6 s)  -> reachable: go direct
 *   2. else   novaxlogistics.com/sb/auth/v1/health (6 s) -> reachable: go via /sb
 *   3. else   stay direct (both dead: the page's own error paths take over)
 * Supabase calls made before the answer wait for it, so a sign-in never goes
 * out on a dead route. Normal visitors only pay one tiny health request.
 *
 * Load it as a plain (non-defer) script BEFORE the Supabase library.
 * ?sbroute=proxy or ?sbroute=direct forces a route for this tab (support use).
 */
(function () {
  "use strict";
  if (window.nvSbRoute) return;

  var DIRECT = "https://rhzunbzbdzicajqtohwp.supabase.co";
  var PROXY = "https://novaxlogistics.com/sb";
  /* Local tests only: point the proxy at `wrangler dev`. Ignored on the live site. */
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && window.NV_SB_PROXY_TEST) PROXY = String(window.NV_SB_PROXY_TEST);
  var KEY = "sb_publishable_yH8i0Q43BAxXoExo95r0rQ_fCeRdHXA";
  var SS_KEY = "nvSbRoute";
  var PROBE_MS = 6000;

  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  var OrigWS = window.WebSocket;
  if (!origFetch) return;

  var mode = null; // "direct" | "proxy" | null (deciding)
  var why = "";

  /* Only "proxy" is remembered (for this tab): a network that could not reach
     supabase.co once rarely can a minute later, and remembering "direct" would
     send a phone that just moved onto a bad network down a dead road. */
  function save() {
    try {
      if (mode === "proxy") sessionStorage.setItem(SS_KEY, "proxy|" + why);
      else sessionStorage.removeItem(SS_KEY);
    } catch (e) {}
  }
  function load() {
    try {
      var forced = (location.search.match(/[?&]sbroute=(proxy|direct)\b/) || [])[1];
      if (forced) { mode = forced; why = "forced"; if (forced === "proxy") save(); return true; }
      var v = sessionStorage.getItem(SS_KEY);
      if (v && v.indexOf("proxy|") === 0) { mode = "proxy"; why = v.slice(6) || "saved"; return true; }
    } catch (e) {}
    return false;
  }

  function ping(base) {
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var t = setTimeout(function () { if (ctl) ctl.abort(); }, PROBE_MS);
    return origFetch(base + "/auth/v1/health", {
      headers: { apikey: KEY },
      cache: "no-store",
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) { clearTimeout(t); return r.status > 0 && r.status < 500; },
            function () { clearTimeout(t); return false; });
  }

  var probing = null;
  function probe(reason) {
    if (probing) return probing;
    probing = ping(DIRECT).then(function (ok) {
      if (ok) return ["direct", reason || "probe"];
      return ping(PROXY).then(function (pok) {
        return pok ? ["proxy", "direct-dead"] : ["direct", "both-dead"];
      });
    }).then(function (r) {
      var was = mode;
      mode = r[0]; why = r[1]; save();
      if (mode === "proxy" && was !== "proxy") {
        try { console.info("NovaX: supabase.co unreachable on this network; using novaxlogistics.com/sb"); } catch (e) {}
        try { if (window.nvSiteEvent) window.nvSiteEvent("sbroute:proxy"); } catch (e) {}
      }
      probing = null;
      return mode;
    });
    return probing;
  }

  function urlOf(input) {
    if (typeof input === "string") return input;
    if (input && typeof input.url === "string") return input.url;
    return String(input || "");
  }
  function toProxy(u) { return PROXY + u.slice(DIRECT.length); }
  function rewrite(input, init) {
    var u = urlOf(input);
    var nu = toProxy(u);
    if (typeof input === "string" || input instanceof URL) return origFetch(nu, init);
    try { return origFetch(new Request(nu, input), init); } catch (e) { return origFetch(nu, init); }
  }
  /* Safe to send twice: reads, and auth calls (a sign-in that never arrived). */
  function safeRetry(u, init, input) {
    var m = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (m === "GET" || m === "HEAD") return true;
    return /\/auth\/v1\/(token|user|logout|recover)/.test(u);
  }

  window.fetch = function (input, init) {
    var u = urlOf(input);
    if (u.indexOf(DIRECT) !== 0) return origFetch(input, init);
    if (mode === "proxy") return rewrite(input, init);
    var safe = safeRetry(u, init, input);

    /* A direct call that fails at the network level: re-check the route once,
       and resend only what is safe to send twice. */
    function recheck(err) {
      return probe("recheck").then(function (m2) {
        if (m2 === "proxy" && safe) return rewrite(input, init);
        throw err;
      });
    }

    var direct = origFetch(input, init);
    /* Route known to work, or a write that must never be sent twice: direct only. */
    if (mode === "direct" || !safe) return direct.catch(recheck);

    /* Still deciding: the direct call and the probe run side by side, so a
       working network loses no time. If the probe finds supabase.co dead
       before the direct call answers, the call goes via /sb instead. */
    return new Promise(function (resolve, reject) {
      var settled = false;
      direct.then(function (r) { if (!settled) { settled = true; resolve(r); } }, function () {});
      probe().then(function (m) {
        if (settled) return;
        if (m === "proxy") { settled = true; rewrite(input, init).then(resolve, reject); return; }
        direct.then(function (r) { if (!settled) { settled = true; resolve(r); } },
                    function (e) { if (settled) return; settled = true; recheck(e).then(resolve, reject); });
      });
    });
  };

  /* Realtime opens wss://<project>.supabase.co/realtime/v1/websocket. */
  if (OrigWS) {
    var WS = function (url, protocols) {
      var u = String(url || "");
      if (mode === "proxy" && u.indexOf("wss://rhzunbzbdzicajqtohwp.supabase.co") === 0) {
        u = PROXY.replace(/^http/, "ws") + u.slice("wss://rhzunbzbdzicajqtohwp.supabase.co".length);
      }
      return protocols === undefined ? new OrigWS(u) : new OrigWS(u, protocols);
    };
    WS.prototype = OrigWS.prototype;
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (k) { try { WS[k] = OrigWS[k]; } catch (e) {} });
    window.WebSocket = WS;
  }

  window.nvSbRoute = {
    mode: function () { return mode; },
    why: function () { return why; },
    ready: function () { return mode ? Promise.resolve(mode) : probe(); },
    probe: probe
  };

  if (!load()) probe();
})();
