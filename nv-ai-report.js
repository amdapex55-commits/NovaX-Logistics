/* Report an AI answer (29 Nov 2026). Google Play asks for in-app reporting of
 * AI-generated content. Adds a "Report" button under every NovaX AI answer
 * (public site, tracking page, both portal assistants) and saves the question
 * and the answer for the office through nv_ai_report
 * (sql_novax_ai_report_20261129.sql). */
(function () {
  if (window.__nvAiReport) return; window.__nvAiReport = 1;
  var KINDS = [
    { bot: ".nvai-m.nvai-b", me: ".nvai-m.nvai-u", surface: "site" },
    { bot: ".nvtai-turn.nvtai-ai", me: ".nvtai-turn.nvtai-me", surface: "tracking" },
    { bot: ".nvauto-m.b", me: ".nvauto-m.u", surface: "merchant" },
    { bot: ".nvai-turn:not(.me) .nvai-say", me: ".nvai-turn.me .nvai-say", surface: "merchant" }
  ];
  var css = document.createElement("style");
  css.textContent = ".nv-airep{align-self:flex-start;display:inline-block;margin:2px 0 4px;padding:7px 2px;min-height:32px;background:none;border:0;font:600 12px/1.3 inherit;font-family:inherit;color:inherit;opacity:.72;text-decoration:underline;cursor:pointer}.nv-airep[disabled]{text-decoration:none;cursor:default;opacity:.85}";
  (document.head || document.documentElement).appendChild(css);

  /* The question this answer replied to: the last "me" bubble before it. */
  function question(bot, sel) {
    var mine = document.querySelectorAll(sel), last = "";
    for (var i = 0; i < mine.length; i++) {
      if (mine[i].compareDocumentPosition(bot) & Node.DOCUMENT_POSITION_FOLLOWING) last = mine[i].textContent;
    }
    return last;
  }
  function send(payload) {
    var C = window.NOVAX_CONFIG || {}, T = window.__nvTrackCfg || {};
    var url = String(C.SB_URL || T.url || "").replace(/\/+$/, ""), key = C.SB_KEY || T.key || "";
    if (!url || !key) return Promise.reject(new Error("no config"));
    var sb = window.__nvSb;
    var session = sb && sb.auth ? sb.auth.getSession().then(function (r) { return r && r.data && r.data.session && r.data.session.access_token; }, function () { return null; }) : Promise.resolve(null);
    return session.then(function (token) {
      return fetch(url + "/rest/v1/rpc/nv_ai_report", { method: "POST",
        headers: { "Content-Type": "application/json", apikey: key, Authorization: "Bearer " + (token || key) },
        body: JSON.stringify(payload) });
    }).then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
      .then(function (j) { if (!j || !j.ok) throw new Error("not saved"); });
  }
  function button(bot, kind) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "nv-airep"; b.textContent = "Report this answer";
    b.addEventListener("click", function () {
      b.disabled = true; b.textContent = "Sending…";
      var demo = window.__NOVAX_DEMO;
      (demo ? Promise.resolve() : send({ p_surface: kind.surface, p_question: String(question(bot, kind.me) || "").slice(0, 1000), p_answer: String(bot.textContent || "").slice(0, 3000) }))
        .then(function () { b.textContent = "Reported. Our team will check it."; })
        .catch(function () { b.disabled = false; b.textContent = "Could not send. Tap to try again."; });
    });
    return b;
  }
  function decorate(bot, kind) {
    if (bot.__nvRep || bot.closest(".nvtai-dots")) return;
    if (bot.classList.contains("nvtai-dots")) return;
    bot.__nvRep = 1;
    bot.insertAdjacentElement("afterend", button(bot, kind));
  }
  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    KINDS.forEach(function (k) {
      if (root.matches(k.bot)) decorate(root, k);
      root.querySelectorAll(k.bot).forEach(function (el) { decorate(el, k); });
    });
  }
  function start() {
    scan(document.body);
    new MutationObserver(function (list) {
      list.forEach(function (m) { m.addedNodes.forEach(scan); });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
