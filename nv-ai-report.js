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
  css.textContent = ".nv-airep{align-self:flex-start;display:inline-block;margin:2px 0 4px;padding:7px 2px;min-height:40px;background:none;border:0;font-family:inherit;font-weight:600;font-size:12px;line-height:1.3;color:inherit;opacity:.72;text-decoration:underline;cursor:pointer}.nv-airep[disabled]{text-decoration:none;cursor:default;opacity:.85}";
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
    /* The portal assistant's "thinking" bubble is removed when the answer
       arrives; a button under it was left behind under the question. */
    if (bot.classList.contains("nvauto-loading") || bot.querySelector(".nv-think")) return;
    bot.__nvRep = 1;
    /* A greeting nobody asked for is fixed text, not an AI answer. The portal's
       Ask AI opener is written by the model, so it keeps its button. */
    if (kind.me !== ".nvai-turn.me .nvai-say" && !question(bot, kind.me)) return;
    bot.__nvRepBtn = button(bot, kind);
    bot.insertAdjacentElement("afterend", bot.__nvRepBtn);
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
      list.forEach(function (m) {
        m.addedNodes.forEach(scan);
        /* An answer that is taken away takes its button with it. */
        m.removedNodes.forEach(function (n) { if (n.__nvRepBtn && !n.isConnected) n.__nvRepBtn.remove(); });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();

/* Ask before anything goes to the AI company (App Store 5.1.2(i), 29 Nov 2026).
 * window.nvAiConsent("account" | "parcel") resolves true once the person has
 * allowed it on this device. "Not now" is not remembered: nothing is sent and
 * the next question asks again. */
(function () {
  if (window.nvAiConsent) return;
  var KEY = "nvAiOk", pending = null, allowed = false;
  window.nvAiConsent = function (kind) {
    try { if (allowed || localStorage.getItem(KEY) === "1") return Promise.resolve(true); } catch (e) { if (allowed) return Promise.resolve(true); }
    if (pending) return pending;
    var what = kind === "parcel"
      ? "your question and this parcel\u2019s tracking details"
      : "your question and the parcel and account details needed to answer it";
    var d = document.createElement("dialog");
    if (typeof d.showModal !== "function") return Promise.resolve(false);
    d.setAttribute("aria-labelledby", "nvAiOkT");
    d.style.cssText = "box-sizing:border-box;width:min(420px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;border:0;border-radius:18px;padding:22px 20px 16px;background:#fff;color:#0d1a13;text-align:left;box-shadow:0 20px 60px rgba(0,0,0,.35)";
    d.innerHTML = '<h3 id="nvAiOkT" tabindex="-1" autofocus style="outline:none;margin:0 0 10px;font-size:19px;font-weight:800;color:#0d1a13">Before you ask NovaX AI</h3>' +
      '<p style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#0d1a13">To write a reply, NovaX sends ' + what + ' to <b>Anthropic</b>, the company that makes the Claude AI model.</p>' +
      '<p style="margin:0 0 14px;font-size:13.5px;line-height:1.45;color:#46544c"><a href="/privacy.html#ai" target="_blank" rel="noopener" style="color:#0b6e4c">Privacy policy</a></p>' +
      '<button type="button" data-yes style="display:block;width:100%;min-height:52px;border:0;border-radius:14px;background:#0b6e4c;color:#fff;font-family:inherit;font-weight:800;font-size:16px;line-height:1.2;cursor:pointer">Allow</button>' +
      '<button type="button" data-no style="display:block;width:100%;min-height:48px;margin-top:6px;border:0;background:none;color:#2b352f;font-family:inherit;font-weight:700;font-size:15px;line-height:1.2;cursor:pointer">Don\u2019t allow</button>';
    document.body.appendChild(d);
    pending = new Promise(function (resolve) {
      function done(yes) {
        pending = null;
        if (yes) { allowed = true; try { localStorage.setItem(KEY, "1"); } catch (e) {} }
        try { d.close(); } catch (e) {}
        d.remove();
        resolve(yes);
      }
      /* Taps here must not count as "outside" the chat panel underneath. */
      ["click", "pointerdown", "mousedown", "touchstart"].forEach(function (n) { d.addEventListener(n, function (e) { e.stopPropagation(); }); });
      /* Inside the app, read the policy without leaving it. */
      d.querySelector("a").addEventListener("click", function (e) {
        var C = window.Capacitor, B = C && C.Plugins && C.Plugins.Browser;
        if (!(C && C.isNativePlatform && C.isNativePlatform() && B && B.open)) return;
        e.preventDefault();
        B.open({ url: "https://novaxlogistics.com/privacy.html#ai", presentationStyle: "popover", toolbarColor: "#06170f" }).catch(function () {});
      });
      d.querySelector("[data-yes]").onclick = function () { done(true); };
      d.querySelector("[data-no]").onclick = function () { done(false); };
      d.addEventListener("cancel", function (e) { e.preventDefault(); done(false); });
      d.showModal();
    });
    return pending;
  };
})();
