(function () {
  "use strict";
  /* ═══ City rider app (29 Sep 2026) ═══════════════════════════════════════
     One rider IS the city. Three jobs, three buttons:
       Pickup   -- collect from shippers in my city, and nothing else
       Delivery -- receive what arrives from other cities, take parcels at my
                   station out, then Delivered / Reattempt / Refused
       Transit  -- send parcels at my station that belong to another city, as a batch
     Everything comes from rider_station_view() and goes back through
     rider_station_action(): the server decides what is legal for this rider's
     cities. Actions are saved on the phone first (offline-safe, one key per
     action, replayed until the server answers). */
  var R = window.NovaXRider, P = window.NovaXPayment;
  /* ═══ PREVIEW (?demo=1) ═════════════════════════════════════════════════
     The rider app with sample data and no sign-in, to show a new rider or a
     partner what it looks like. Same rule as the merchant portal's demo:
     there is no account and no connection to NovaX at all. The "server" is
     an object in this page's memory (demoClient, below), so a real station
     can be neither read nor changed, and nothing is kept on the phone.
     Everything about it is inert unless ?demo is in the address. */
  var DEMO = (function () { try { return new URLSearchParams(location.search).has("demo"); } catch (_) { return /[?&]demo\b/.test(location.search); } })();
  var store = DEMO ? (function () { var m = {}; return { getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; }, setItem: function (k, v) { m[k] = String(v); }, removeItem: function (k) { delete m[k]; } }; })() : (function () { try { return window.localStorage; } catch (_) { return null; } })();
  var GONE = ["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_not_found", "user_banned"];
  async function refreshFailIsUnclear(res) {
    try { var b = await res.clone().json(), c = b && (b.code || b.error_code); return GONE.indexOf(String(c || "")) < 0 && !/refresh token|session.*(not found|expired)/i.test(String(b && (b.msg || b.message || b.error_description) || "")); }
    catch (_) { return true; }   /* not JSON: a proxy or filter page, never Supabase's own verdict */
  }
  var sb = DEMO ? demoClient() : window.supabase && window.supabase.createClient(
    "https://rhzunbzbdzicajqtohwp.supabase.co", "sb_publishable_yH8i0Q43BAxXoExo95r0rQ_fCeRdHXA",
    { global: { fetch: async function (url, options) {
      var controller = new AbortController(), timer = setTimeout(function () { controller.abort(); }, 20000);
      var source = options && options.signal;
      function abort() { controller.abort(); }
      if (source) { if (source.aborted) abort(); else source.addEventListener("abort", abort, { once: true }); }
      try {
        var res = await fetch(url, Object.assign({}, options, { signal: controller.signal }));
        /* 10 Dec 2026: riders were signed out every few days while their
           login was still alive on the server. When a token refresh came back
           with anything but a clear "this login is gone" (a 403 page from a
           proxy or a filter, a 400 with no code, a 429), the Supabase library
           dropped the login on the phone. Such an answer is now treated like
           no signal: the login stays and the refresh is tried again. */
        if (!res.ok && /\/auth\/v1\/token\?grant_type=refresh_token/.test(String(url)) && await refreshFailIsUnclear(res)) throw new TypeError("Token refresh did not get a clear answer; keeping the login.");
        return res;
      }
      finally { clearTimeout(timer); if (source) source.removeEventListener("abort", abort); }
    } } });
  if (sb && !DEMO) window.NovaXRiderClient = sb;   /* rider.html's Instant check uses this one client */
  var userId, riderId, queue, cacheKey, authSubscription, lastSync = 0, lastAttempt = 0, lastFull = 0, stampOff = false, checking = false, connected = false;
  var busy = false, loading = false, flushing = false, authorized = false, retryTimer = null, retryDelay = 0;
  var data = { rider: null, parcels: [], batches: [], cash: null };
  var ui = { view: "process", ptab: "station", tab: { delivery: "station" }, sel: new Set(), selScope: "", transitTo: "", openBatch: {}, openAwb: {}, openToday: {}, pickOff: new Set(), pickOpen: {} };

  /* ---- words: English / Roman Urdu -------------------------------------- */
  var LANG = "en";
  try { LANG = localStorage.getItem("novaxRiderLang") === "ur" ? "ur" : "en"; } catch (_) {}
  var TXT = {
    pickup: ["Parcel Pickup", "Parcel Uthana"], delivery: ["Parcel Delivery", "Parcel Delivery"], transit: ["Parcel Transit", "Doosre Shehar Bhejna"],
    home: ["Home", "Home"], navProcess: ["Process", "Kaam"], navParcels: ["My parcels", "Mere parcel"], navMoney: ["Money", "Paisa"], todayCod: ["Today\u2019s COD", "Aaj ki COD"], todayCodN: ["{n} delivered today", "Aaj {n} deliver hue"], expAdd: ["Add an expense", "Kharcha daalein"], expWhat: ["What for?", "Kis cheez ka?"], expAmt: ["Amount (Rs)", "Raqam (Rs)"], expNote: ["What was the money spent on?", "Paise kis cheez par lage?"], expNoteNeed: ["Write what the money was spent on.", "Likhein paise kis cheez par lage."], expSave: ["Save expense", "Kharcha save karein"], depH: ["Hand over the cash", "Cash jama karwayein"], codWithYou: ["COD with you", "Aap ke paas COD"], lessExp: ["Less expenses", "Kharche minus"], toHand: ["To hand over", "Jama karwana hai"], waitOffice: ["Sent, waiting for the office", "Bhej diya, office ki tasdeeq baqi"], manifests: ["Arriving bilties", "Aane wali bilty"],
    biltyNo: ["Bilty #{n}", "Bilty #{n}"], biltyNew: ["New bilty", "Nayi bilty"], biltyNewHelp: ["The number comes by itself", "Number khud lag jayega"],
    biltyAdd: ["Add to bilty #{n}", "Bilty #{n} mein daalein"], biltyAddHelp: ["{when} · {k} parcels already · not arrived yet", "{when} · pehle se {k} parcel · abhi pohanchi nahi"],
    biltyAsk: ["Same sack as a bilty you already sent today? Pick it. Otherwise start a new bilty.", "Kya yeh usi bori mein ja rahe hain jo aaj pehle bheji? Woh bilty chunein. Warna nayi bilty."],
    biltySlip: ["Bus slip number (optional)", "Bus ki parchi ka number (zaroori nahi)"], biltySent: ["Bilty #{n}: {k} parcels on the way to {city}", "Bilty #{n}: {k} parcel {city} ki taraf rawana"],
    waitHub: ["Still on the way to {hub} hub", "Abhi {hub} hub ki taraf"], waitAtHub: ["At {hub} hub, not sent on yet", "{hub} hub par, abhi aage nahi bheja"],
    manifestHelp: ["Each bilty is listed on its own with its number and the day it was sent. Receive a whole bilty in one tap, then untick anything that did not come.", "Har bilty alag dikhti hai, number aur bhejne ke din ke saath. Poori bilty ek tap mein receive karein, jo nahi aaya us ka tick hata dein."],
    toSendH: ["To send on", "Aage bhejna"], toCollectH: ["To collect", "Uthana hai"], procTitle: ["Process parcels", "Parcel process karein"], procHelp: ["Type, paste or scan tracking numbers. The N is optional and the commas go in by themselves.", "Tracking number likhein, paste ya scan karein. N zaroori nahi, comma khud lag jata hai."], navPickup: ["Pickup", "Uthana"], navDelivery: ["Delivery", "Delivery"], navTransit: ["Transit", "Bhejna"], navCash: ["Cash", "Cash"],
    receiveTab: ["Arriving", "Aane wale"],
    pickupHelp: ["Parcels to collect from shippers in {city}.", "{city} ke shippers se uthane wale parcel."],
    receiveHelp: ["On their way to your station from another city. Mark them received when they reach you.", "Doosre shehar se aap ke station aa rahe hain. Pohanchne par received lagayein."],
    wrongCity: ["This address looks like {looks}, not {city}. Do not go. Tell the office.", "Yeh address {looks} ka lagta hai, {city} ka nahi. Mat jayein. Office ko batayein."],
    stationTab: ["Arrived at your station", "Station par pohanch gaye"], takeOut: ["Take out for delivery", "Delivery ke liye nikalein"], outTab: ["Out for delivery", "Delivery par nikle"], stationTabS: ["Station", "Station"], outTabS: ["Out", "Nikle"], naTabS: ["Not avail.", "Nahi mila"], rfTabS: ["Refused", "Mana"], doneTabS: ["Delivered", "Deliver"], reH: ["Reattempt", "Reattempt"], naH: ["Consignee not available", "Customer nahi mila"], rfH: ["Refused", "Mana kar diya"], doneToday: ["Delivered today", "Aaj deliver hue"],
    attention: ["Needs attention", "Dhyan dein"], waitShipper: ["{n} refused / not available are waiting for the shipper’s decision. Nothing to do now.", "{n} mana / nahi mila parcel shipper ke faislay ke intezar mein hain. Abhi kuch nahi karna."],
    seeThem: ["See them", "Dekhein"], notTaken: ["Not accepted by NovaX", "NovaX ne qabool nahi kiya"], tryAgain: ["Try again", "Dobara bhejein"], removeIt: ["Remove", "Hata dein"],
    cashWaitSend: ["Waiting for your saved deliveries to reach NovaX. The handover opens after they send.", "Aap ki saved deliveries NovaX ko ja rahi hain. Us ke baad cash jama kar sakte hain."],
    cashOffline: ["No internet. Connect to record the handover.", "Internet nahi hai. Cash jama karne ke liye internet on karein."], todayList: ["What you marked today", "Aaj aap ne kya lagaya"], noneToday: ["Nothing marked yet today.", "Aaj abhi kuch nahi lagaya."],
    voiceSent: ["Voice note sent", "Voice note bhej diya"], voiceSkipped: ["Mic blocked", "Mic band tha"], voiceMissing: ["No voice note", "Voice note nahi"], transitHelp: ["Parcels at your station that belong to another city. Send them together as one batch.", "Yeh parcel doosre shehar ke hain. Sab ek batch mein bhejein."],
    sentBatches: ["Batches sent", "Bheje gaye batch"], cash: ["Cash", "Cash"], method: ["How was it sent?", "Kaise bheja?"], txn: ["Transaction ID", "Transaction ID"],
    handover: ["Submit handover", "Jama karwa diya \u2014 submit"], cashToHand: ["Cash to hand over", "Jama karwana hai"], awaitingOffice: ["Awaiting office confirmation", "Office ki tasdeeq baqi"],
    confirmedCash: ["Confirmed · recent", "Tasdeeq ho gayi"], expenses: ["Expenses", "Kharche"], clear: ["Clear", "Hatao"],
    collectN: ["Mark {n} collected", "{n} parcel utha liye"], pickChoose: ["Choose parcels · {n} of {all} ticked", "Parcel chunein · {all} mein se {n} tick"], pickAll: ["Tick all", "Sab tick"], pickNone: ["Untick all", "Sab hatao"], pickNoneMsg: ["Tick the parcels you picked up.", "Jo parcel uthaye un par tick karein."], pickPartT: ["Collect {n} of {all}?", "{all} mein se {n} uthaye?"], pickPartX: ["{n} ticked parcels will be marked collected. {left} not ticked stay here for the next pickup.", "{n} tick wale parcel collected lagenge. {left} jo tick nahi, agli pickup ke liye yahin rahenge."], receiveN: ["Mark {n} received", "{n} parcel mil gaye"], looseCheck: ["Check which of these {n} came", "In {n} mein se jo aaye, tick karein"], looseText: ["None of these are in a bilty, so nothing is ticked. Tick only the parcels in your hands.", "Yeh kisi bilty mein nahi, is liye koi tick nahi laga. Sirf wohi tick karein jo aap ke haath mein hain."], outN: ["Take {n} out for delivery", "{n} delivery ke liye nikale"],
    sendN: ["Send {n} to {city}", "{n} parcel {city} bhejo"], delivered: ["Delivered", "Deliver ho gaya"], reattempt: ["Reattempt", "Dobara jana"],
    refused: ["Refused", "Mana kar diya"], notAvailable: ["Not available", "Nahi mila"], returned: ["Returned to shipper", "Shipper ko wapis de diya"],
    selectAll: ["Select all", "Sab chuno"], nothing: ["Nothing here.", "Yahan kuch nahi."], call: ["Call", "Call"], directions: ["Directions", "Rasta"],
    saved: ["Saved on phone — sending…", "Phone par save — bhej rahe hain…"], attempts: ["attempt", "koshish"], toCollect: ["to collect", "uthane hain"],
    incoming: ["arriving", "aane wale"], atStation: ["at station", "station par"], outNow: ["out now", "rastay mein"], toSend: ["to send", "bhejne hain"],
    exchange: ["Exchange done", "Exchange ho gaya"], cantExchange: ["Can’t exchange", "Exchange nahi hua"],
    voiceTitle: ["Voice note for the shipper", "Shipper ke liye awaaz ka paigham"],
    voiceAsk: ["Tell the shipper what happened at the door. Up to 60 seconds.", "Shipper ko batayein darwaze par kya hua. 60 second tak."],
    voiceTapStart: ["Tap to record", "Record karein"], voiceTapStop: ["Tap to stop", "Rokein"],
    voiceAgain: ["Record again", "Dobara record"], voiceSend: ["Send voice note", "Paigham bhejein"],
    voiceRetryMic: ["Try again", "Dobara koshish"], voiceSkip: ["Mic blocked, skip", "Mic band, skip"],
    voiceLater: ["Record later", "Baad mein record karein"], voiceRecordNow: ["Record now", "Abhi record karein"], voiceGone: ["This parcel is no longer on your list, so its voice note cannot be added from here.", "Yeh parcel ab aap ki list mein nahi, is ka voice note yahan se nahi lag sakta."],
    voiceShort: ["Too short. Speak for at least 3 seconds.", "Bohat chhota. Kam az kam 3 second bolein."],
    voiceBig: ["This recording is too large. Record a shorter note.", "Recording bohat bari hai. Chhota paigham record karein."],
    voiceBlocked: ["Your phone blocked the microphone. Allow it for this app (tap the lock icon next to the address, then Microphone), then tap Try again.", "Phone ne mic band kar diya hai. Is app ke liye mic allow karein (address ke saath lock icon, phir Microphone), phir Dobara koshish dabayein."],
    voiceNoMic: ["The microphone could not be started on this phone.", "Is phone par mic shuru nahi ho saka."],
    voiceRecorded: ["Recorded {len}. Listen, then send.", "{len} record hua. Sun kar bhejein."],
    voicePending: ["Voice note waiting to send", "Awaaz ka paigham bhejna baqi hai"], voiceSent: ["Voice note sent", "Awaaz ka paigham chala gaya"],
    voiceSaved: ["Voice note saved. It sends after the parcel update.", "Paigham save ho gaya. Parcel update ke baad jayega."],
    showAwbs: ["Show the {n} tracking numbers", "{n} tracking number dekhein"], showAwb1: ["Show the tracking number", "Tracking number dekhein"], stReceived: ["received", "mil gaya"], stSelected: ["ticked", "tick"],
    stWaiting: ["on the way", "raste mein"], stElsewhere: ["not in your list", "aap ki list mein nahi"],
    checkTitle: ["Check the {n} parcels", "{n} parcel check karein"], checkTitle1: ["Check the parcel", "Parcel check karein"],
    checkText: ["Keep the tick on every parcel you have in your hands. Untick any that did not arrive. Only ticked parcels are marked received.", "Jo parcel aap ke haath mein hai us par tick rehne dein. Jo nahi aaya us ka tick hata dein. Sirf tick wale received honge."],
    checkCount: ["{k} of {n} ticked", "{n} mein se {k} par tick"], returnsGroup: ["Returns coming back", "Wapis aane wale"], noBatch: ["Not in a batch", "Batch ke baghair"],
    demoBar: ["Preview with sample data. Nothing here is real, and nothing is saved.", "Yeh sirf namoona hai. Yahan kuch asli nahi, aur kuch save nahi hota."], demoExit: ["Exit", "Band"],
    demoNoCall: ["Preview: calls and WhatsApp are switched off.", "Namoona: call aur WhatsApp band hain."],
    installTitle: ["Add NovaX Rider to your home screen", "NovaX Rider ko home screen par lagayein"], installSub: ["It opens like an app, with one tap.", "App ki tarah ek tap se khulega."],
    installBtn: ["Add", "Lagayein"], installDone: ["NovaX Rider is on your home screen.", "NovaX Rider home screen par lag gaya."],
    installAndroid: ["Tap ⋮ at the top right of Chrome, then “Add to Home screen”. On some phones it says “Install app”. If it is not in the list, tap “Open in Chrome” below and tap Add again there.", "Chrome mein upar dayein ⋮ dabayein, phir “Add to Home screen”. Kuch phones mein “Install app” likha hota hai. Agar list mein na ho to neeche “Chrome mein kholein” dabayein aur wahan dobara Lagayein dabayein."],
    installSamsung: ["Tap ☰ at the bottom right, then “Add page to”, then “Home screen”. Or tap “Open in Chrome” below and tap Add there.", "Neeche dayein ☰ dabayein, phir “Add page to”, phir “Home screen”. Ya neeche “Chrome mein kholein” dabayein aur wahan Lagayein dabayein."],
    installFirefox: ["Tap ⋮, then “Add to Home screen” (or “Install”). Or tap “Open in Chrome” below and tap Add there.", "⋮ dabayein, phir “Add to Home screen” (ya “Install”). Ya neeche “Chrome mein kholein” dabayein aur wahan Lagayein dabayein."],
    installOpera: ["Tap the Opera menu, then “Add to…”, then “Home screen”. Or tap “Open in Chrome” below and tap Add there.", "Opera ka menu dabayein, phir “Add to…”, phir “Home screen”. Ya neeche “Chrome mein kholein” dabayein aur wahan Lagayein dabayein."],
    installEdge: ["Tap ☰ at the bottom, then “Add to phone”. Or tap “Open in Chrome” below and tap Add there.", "Neeche ☰ dabayein, phir “Add to phone”. Ya neeche “Chrome mein kholein” dabayein aur wahan Lagayein dabayein."],
    installOtherAndroid: ["This browser cannot put an app on the home screen. Tap “Open in Chrome” below, then tap Add there.", "Is browser se app home screen par nahi lagti. Neeche “Chrome mein kholein” dabayein, phir wahan Lagayein dabayein."],
    installIos: ["Tap the Share button (the square with an arrow) at the bottom of Safari, then “Add to Home Screen”, then “Add”.", "Safari ke neeche Share button (teer wala dabba) dabayein, phir “Add to Home Screen”, phir “Add”."],
    installIosOther: ["Tap the Share button, then “Add to Home Screen”. If it is not there, open this page in Safari and do the same.", "Share button dabayein, phir “Add to Home Screen”. Agar na ho to yeh page Safari mein kholein aur wahi karein."],
    installDesktop: ["This is made for the rider’s phone. On a computer, click the install icon at the right end of the address bar in Chrome or Edge.", "Yeh rider ke phone ke liye hai. Computer par Chrome ya Edge mein address bar ke dayein kinare install ka nishan dabayein."],
    installReady: ["Ready. Tap Add now.", "Tayyar hai. Ab Lagayein dabayein."], installOpenChrome: ["Open in Chrome", "Chrome mein kholein"],
    gpsWait: ["Getting GPS…", "GPS dhoond rahe hain…"],
    geoOff: ["Location is off for this app, so the office cannot see where you deliver. Turn it on: tap the icon left of the web address, then Permissions, then Location, then Allow. Or phone Settings, Apps, Chrome, Permissions, Location.",
      "Is app ki Location band hai, office ko pata nahi chalta aap ne kahan deliver kiya. On karein: web address ke baayein nishan dabayein, phir Permissions, phir Location, phir Allow. Ya phone Settings, Apps, Chrome, Permissions, Location."],
    routeTitle: ["Today's route", "Aaj ka rasta"], routeSum: ["{n} stops · {km} km", "{n} stop · {km} km"], distToday: ["Distance today", "Aaj ka faasla"],
    routeNote: ["Straight line from each stop to the next. The road is longer. Stops without GPS are not counted.", "Har stop se agle tak seedhi line. Sarak ka rasta lamba hota hai. Baghair GPS wale stop nahi gine jaate."],
    routeMap: ["Open on map", "Map par dekhein"],
    act_delivered: ["Delivered", "Deliver"], act_refused: ["Refused", "Mana"], act_not_available: ["Not available", "Nahi mila"], act_reattempt: ["Reattempt", "Dobara"],
    act_out: ["Took out", "Delivery ke liye nikale"], act_collect: ["Collected", "Uthaye"], act_receive: ["Received", "Station par mile"], act_transit: ["Sent", "Bheje"],
    flag_same: ["same place as the stop before", "pichle stop wali jagah"], flag_weak: ["weak GPS, not counted", "GPS kamzor, nahi gina"],
    flag_nogps: ["no GPS", "GPS nahi"], flag_jump: ["GPS jumped, not counted", "GPS ghalat, nahi gina"],
    shopNote: ["Shop's note", "Shop ka note"], mayOpen: ["May open before paying", "Pay se pehle khol sakta hai"], noOpen: ["Do not open", "Kholne na dein"], fragile: ["Fragile", "Nazuk"]
  };
  function t(k, vars) { var s = (TXT[k] || [k, k])[LANG === "ur" ? 1 : 0]; if (vars) Object.keys(vars).forEach(function (v) { s = s.split("{" + v + "}").join(vars[v]); }); return s; }
  function paintWords() {
    document.querySelectorAll("[data-t]").forEach(function (el) { el.textContent = t(el.getAttribute("data-t")); });
    q("langBtn").textContent = LANG === "ur" ? "English" : "Urdu";
    if (installStepsKey && q("installSteps")) q("installSteps").textContent = t(installStepsKey);
    document.documentElement.lang = LANG === "ur" ? "ur-Latn" : "en";
  }

  function q(id) { return document.getElementById(id); }
  /* The bottom bar sat on top of the keyboard and took a strip of an already
     short screen. It steps aside while the keyboard is up. Measured by height,
     not focus, so closing the keyboard with Back brings it straight back. */
  (function () {
    var vv = window.visualViewport, tall = 0, wide = 0;
    function fit() {
      var h = vv ? vv.height : window.innerHeight;
      if (window.innerWidth !== wide) { wide = window.innerWidth; tall = 0; }
      if (h > tall) tall = h;
      var a = document.activeElement, typing = !!a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && !/^(checkbox|radio|file|button|submit)$/.test(a.type);
      var up = typing && tall - h > 140;
      document.body.classList.toggle("kb-up", up);
      if (up) setTimeout(function () { var r = a.getBoundingClientRect(); if (r.bottom > (vv ? vv.height : window.innerHeight) - 8 || r.top < 70) a.scrollIntoView({ block: "center" }); }, 80);
    }
    window.addEventListener("resize", fit);
    if (vv) vv.addEventListener("resize", fit);
    document.addEventListener("focusin", function () { setTimeout(fit, 250); });
    document.addEventListener("focusout", function () { setTimeout(fit, 120); });
    fit();
  })();
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function money(v) { return "Rs " + Number(v || 0).toLocaleString("en-PK", { maximumFractionDigits: 2 }); }
  function today() { return R.day(new Date()); }
  /* 28 Nov 2026 audit: database and network errors reached riders word for
     word ("JWT expired", "duplicate key value violates…"). Errors NovaX
     writes for riders are already plain sentences and pass through; the raw
     ones become what to do next. */
  function plain(text) {
    var s = String(text || "");
    if (/jwt|refresh token|not authenticated|invalid claim|session (has )?expired|\b401\b/i.test(s))
      return LANG === "ur" ? "Aap ka sign-in khatam ho gaya. Dobara sign in karein; jo mark kiya woh phone par mehfooz hai." : "Your sign-in ran out. Sign in again; what you marked is kept on this phone.";
    if (/failed to fetch|networkerror|network (request )?failed|load failed|timed? ?out|fetch error|\b50[234]\b/i.test(s))
      return LANG === "ur" ? "Abhi internet nahi chal raha. Signal aane par dobara karein. Parcel ke marks phone par rehte hain aur khud chale jate hain." : "No internet right now. Try again when the signal is back. Parcel marks stay on this phone and send by themselves.";
    if (/permission denied for|row-level security/i.test(s))
      return LANG === "ur" ? "NovaX ne aap ke rider ID par yeh allow nahi kiya. Office ko call karein." : "NovaX did not allow this for your rider ID. Call the office.";
    if (/duplicate key|violates|constraint|PGRST|syntax error|column .* does not exist|relation .* does not exist|function .* does not exist|null value in|invalid input syntax/i.test(s))
      return LANG === "ur" ? "NovaX yeh save nahi kar saka. Office ko call karein aur yeh batayein: " + s.slice(0, 60) : "NovaX could not save this. Call the office and read them this: " + s.slice(0, 60);
    return s;
  }
  function msg(text, type, id) { var el = q(id || "notice"); el.className = "notice show " + (type || "info"); el.textContent = type === "error" ? plain(text) : text; }
  function failGate(text) {
    q("gateSpin").classList.add("hidden"); q("gateTitle").textContent = "Station unavailable";
    q("gateText").textContent = text; q("retryBtn").classList.remove("hidden"); q("loginLink").classList.remove("hidden");
  }
  function jobs() { return queue ? queue.read() : []; }
  function key(prefix) { return prefix + "-" + riderId + "-" + crypto.randomUUID(); }
  function lock(fn) {
    if (!navigator.locks) return Promise.reject(new Error("Update this browser before saving rider actions. Secure local locking is unavailable."));
    return navigator.locks.request(queue.key, fn);
  }
  var toastTimer = null;
  function ping(text, type, buzz) {
    var el = q("riderToast");
    if (!el) { el = document.createElement("div"); el.id = "riderToast"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite"); document.body.appendChild(el); }
    el.className = "rider-toast show " + (type || "info"); el.textContent = type === "error" ? plain(text) : text;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.className = "rider-toast " + (type || "info"); }, type === "error" ? 6000 : 3200);
    try { if (buzz && navigator.vibrate) navigator.vibrate(buzz); } catch (_) {}
  }
  function paintNetwork() {
    var ur = LANG === "ur";
    q("network").textContent = !navigator.onLine ? "Offline" : connected ? (ur ? "Juda hua hai" : "Connected") : (ur ? "Connection pakka nahi" : "Connection unverified");
    q("network").style.color = connected && navigator.onLine ? "#087854" : "#a72d24";
    var waiting = queue ? jobs().filter(function (j) { return j.state !== "review"; }).length : 0;
    if (waiting) q("network").textContent += " · " + waiting + (ur ? " save hain, jana baqi" : " saved, waiting to send");
    var mins = Math.floor((Date.now() - lastSync) / 60000);
    q("lastSync").textContent = !lastSync ? (ur ? "Abhi sync nahi hua" : "Not synced yet") : mins < 1 ? (ur ? "Taaza hai" : "Up to date") : ur ? mins + " min pehle sync hua" : "Synced " + mins + " min ago";
    /* 2 Dec 2026 (audit item 68): when it is not connected, say when it last
       tried, so "Offline" is not the whole story. */
    if ((!navigator.onLine || !connected) && lastAttempt) q("lastSync").textContent += (ur ? " · aakhri koshish " : " · last attempt ") + clock(lastAttempt);
    /* Audit item 66: the count of actions still waiting for NovaX stays in the
       (sticky) header until the server has acknowledged every one. */
    var pill = q("pendingPill");
    if (pill) { pill.hidden = !waiting; pill.textContent = waiting + (ur ? " baqi" : " waiting"); pill.setAttribute("aria-label", waiting + (ur ? " actions NovaX ko jana baqi" : " actions waiting to reach NovaX")); }
  }
  function clock(ms) { try { return new Date(ms).toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Karachi" }).toLowerCase(); } catch (_) { return ""; } }
  function paintQueue() {
    var list = jobs(), review = list.filter(function (j) { return j.state === "review"; });
    q("queueNote").className = "notice";
    var waiting = list.length - review.length;
    if (waiting) msg(waiting === 1 ? "1 action saved on this phone, sending to NovaX…" : waiting + " actions saved on this phone, sending to NovaX…", "info", "queueNote");
    /* 2 Dec 2026 (audit item 67): what each waiting action is, when it was
       saved, whether it has a GPS fix, and why the last try did not go. */
    var ur = LANG === "ur", wl = list.filter(function (j) { return j.state !== "review"; });
    var det = q("queueWaiting");
    if (!det) { det = document.createElement("details"); det.id = "queueWaiting"; det.className = "queue-waiting"; q("queueNote").insertAdjacentElement("afterend", det); }
    det.hidden = !wl.length;
    if (wl.length) det.innerHTML = '<summary>' + esc(ur ? "Kya kya baqi hai" : "What is waiting") + '</summary>' + wl.map(function (j) {
      var what = DONE_VERB[j.action || j.to] || (j.kind === "expense" ? "Expense" : j.kind === "deposit" ? "Cash handover" : j.kind === "swap" ? "Nova Swap" : "Action");
      var awbs = (j.list || (j.awb ? [j.awb] : [])), loc = j.location;
      var gpsTxt = loc && loc.lat ? "GPS ±" + Math.round(loc.accuracy || 0) + " m" : (j.kind === "expense" || j.kind === "deposit" ? "" : (ur ? "GPS nahi" : "No GPS"));
      return '<p><b>' + esc(what) + (awbs.length ? ' · ' + esc(awbs.slice(0, 4).join(", ")) + (awbs.length > 4 ? " +" + (awbs.length - 4) : "") : "") + '</b><br><small>' +
        esc((ur ? "Save hua " : "Saved ") + clock(Date.parse(j.at || 0))) + (gpsTxt ? " · " + esc(gpsTxt) : "") +
        (j.lastError ? " · " + esc((ur ? "Aakhri koshish " : "Last try ") + clock(Date.parse(j.lastTry || 0)) + ": " + j.lastError) : "") + '</small></p>';
    }).join("");
    /* 21 Oct 2026 audit: these cards showed a reference code and "office
       review", but the office never saw them. Now they say in plain words
       what NovaX refused and why, and the refusal is logged for the office. */
    q("queueReview").innerHTML = review.map(function (j) {
      var what = DONE_VERB[j.action || j.to] || (j.kind === "expense" ? "Expense" : j.kind === "deposit" ? "Cash handover" : j.kind === "swap" ? "Nova Swap" : "Action");
      var awbs = (j.list || (j.awb ? [j.awb] : [])), why = String(j.error || "").replace(/^[A-Z]\d{6,}:\s*/, "");
      return '<article class="parcel reject"><b>' + esc(t("notTaken")) + '</b><p><b>' + esc(what) + (awbs.length ? ' · ' + esc(awbs.slice(0, 6).join(", ")) + (awbs.length > 6 ? " +" + (awbs.length - 6) : "") : "") + '</b></p><p>' + esc(why || "Ask the office.") + '</p>' +
        '<div class="actions"><button class="btn secondary" data-write data-retry="' + esc(j.key) + '">' + esc(t("tryAgain")) + '</button><button class="btn danger" data-write data-discard="' + esc(j.key) + '">' + esc(t("removeIt")) + '</button></div></article>';
    }).join("");
  }
  /* Saved actions that change what cash the rider holds. Anything else --
     a disputed pickup, a transit batch -- must not freeze the handover. */
  function cashJobs() {
    /* A refused action is not counted by NovaX, so it must not hold the
       handover shut (21 Oct 2026 audit): only actions still sending do. */
    return jobs().filter(function (j) {
      return j.state !== "review" && (j.kind === "deposit" || j.kind === "expense" || (j.kind === "swap" && j.outcome === "exchanged") ||
        (j.kind === "station" && j.action === "delivered") || (j.kind === "status" && j.to === "Delivered"));
    });
  }
  function controls() {
    document.querySelectorAll("[data-write]").forEach(function (b) { b.disabled = busy || flushing || !authorized || b.hasAttribute("data-blocked"); });
    q("depositCashBtn").disabled = busy || flushing || !authorized || !connected || !navigator.onLine || !data.cash || !data.cash.count || cashJobs().length > 0 || data.cash.review;
    var cw = q("cashWhy");
    if (cw) { var why = !data.cash || !data.cash.count ? "" : !navigator.onLine || !connected ? t("cashOffline") : cashJobs().length ? t("cashWaitSend") : ""; cw.textContent = why; cw.classList.toggle("hidden", !why); }
    q("refreshBtn").disabled = loading || busy || flushing; paintNetwork();
  }
  function payment(p) { return P.classify({ cod: p.cod, paymentMode: p.meta.paymentMode || p.meta.payment_mode }); }

  /* ---- parcels ----------------------------------------------------------- */
  function pendingAwbs() {
    var s = new Set();
    jobs().forEach(function (j) { if (j.state !== "review") (j.list || (j.awb ? [j.awb] : [])).forEach(function (a) { s.add(String(a).toUpperCase()); }); });
    return s;
  }
  function inBucket(b) { return data.parcels.filter(function (p) { return p.bucket === b; }); }
  function isReturn(p) { return /return/i.test(p.status) || (p.status === "Ready for return"); }
  function where(p) {
    /* The people a rider meets for this parcel: the shipper for a pickup or a
       return going home, the customer for everything else. */
    var s = p.shipper || {};
    if (p.bucket === "pickup" || /^Return (received|out)/.test(p.status)) return { name: s.name || "Shipper", phone: s.phone || "", address: s.address || "", city: p.origin };
    var pc = p.meta.pickupContact;
    return { name: p.consignee, phone: p.phone, address: p.address, city: p.city, alt: pc };
  }
  /* The WhatsApp button opens a chat with this message already typed (14 Oct
     2026). A rider writes to a customer mostly to ask where they are, and a
     message from an unknown number asking for a location reads like a scam
     unless it says who is writing, which parcel, from which shop, and what
     is owed. The tracking link lets the customer check that it is real. A
     return goes to the shop, so it says whose parcel is coming back. Written
     in the language the rider has chosen in the app. */
  function waText(p, pay) {
    var ur = LANG === "ur", rider = (data.rider && data.rider.name) || "", shop = (p.shipper && p.shipper.name) || "";
    var m = p.meta || {}, lines;
    if (isReturn(p) || m.swapLeg === "back") {
      lines = ur
        ? ["Assalam o Alaikum! Main " + rider + ", NovaX Logistics se. Aap ka wapis aane wala parcel le kar aa raha hoon.", "Meherbani kar ke yahan WhatsApp par apni location bhej dein.", "",
           "Parcel: " + p.awb, "Customer: " + (p.consignee || "") + (p.city ? ", " + p.city : ""), "Kuch ada nahi karna."]
        : ["Assalam o Alaikum! I am " + rider + " from NovaX Logistics. I am bringing back your returned parcel.", "Please send me your location here on WhatsApp.", "",
           "Parcel: " + p.awb, "Customer: " + (p.consignee || "") + (p.city ? ", " + p.city : ""), "Nothing to pay."];
    } else {
      var cash = pay.conflict ? "" : pay.collectable > 0 ? (ur ? "Ada karne hain: " : "Cash to pay: ") + money(pay.collectable)
        : (ur ? "Pehle se ada ho chuka hai, kuch nahi dena." : "Already paid, nothing to pay.");
      lines = ur
        ? ["Assalam o Alaikum! Main " + rider + ", NovaX Logistics se. Aap ka parcel le kar aa raha hoon.", "Meherbani kar ke yahan WhatsApp par apni location bhej dein taa ke main aap tak pohanch sakoon.", "",
           "Parcel: " + p.awb, shop ? "Bhejne wala: " + shop : "", m.category ? "Saman: " + m.category : "", m.orderId ? "Order: " + m.orderId : "", cash]
        : ["Assalam o Alaikum! I am " + rider + " from NovaX Logistics. I am bringing your parcel.", "Please send me your location here on WhatsApp so I can reach you.", "",
           "Parcel: " + p.awb, shop ? "From: " + shop : "", m.category ? "Contents: " + m.category : "", m.orderId ? "Order: " + m.orderId : "", cash];
      if (m.swapLeg === "out") lines.push(ur ? "Badalne wala purana saman tayyar rakhein." : "Please keep the item you are exchanging ready.");
    }
    lines.push((ur ? "Track: " : "Track it: ") + "https://novaxlogistics.com/tracking.html?" + (DEMO ? "demo=1&" : "") + "awb=" + encodeURIComponent(p.awb));
    return lines.filter(function (x, i) { return x !== "" || i === 2; }).join("\n");
  }
  /* Why the server would refuse to take this parcel out right now. */
  function outLock(p) {
    if (p.bucket !== "station") return "";
    var retry = /^(Refused|Consignee not available|Reattempt|Reassigned|Parcel received at destination)$/.test(p.status);
    if (retry && Number(p.attempts || 0) >= 3) return LANG === "ur" ? "3 dafa ja chuke — office wapsi karega" : "3 attempts done — the office sends it back";
    return "";
  }
  /* 21 Oct 2026: a Reattempt booked for a later day used to be locked for
     every rider until that day (Khalid marked one, Arsalan could not take it
     out). Now it is a warning: any rider of the city can take it out after
     confirming. Returns the day the customer asked for, or "". */
  function laterDay(p) {
    if (p.bucket !== "station" || p.status !== "Reattempt") return "";
    var nx = String(p.meta.nextAttempt || "");
    return /^\d{4}-\d{2}-\d{2}$/.test(nx) && nx > today() ? nx : "";
  }
  function dayLabel(d) { try { return new Date(d + "T12:00:00+05:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Karachi" }); } catch (_) { return d; } }
  function card(p, opts) {
    opts = opts || {};
    var c = where(p), pend = pendingAwbs().has(p.awb.toUpperCase()), pay = payment(p), lock = p.bucket === "station" ? outLock(p) : "";
    var vn = VOICE.pending[p.awb.toUpperCase()];
    var call = R.phone(c.phone), validPhone = /^\+?\d{9,15}$/.test(call);
    var sel = opts.select ? '<input type="checkbox" class="pick" data-pick="' + esc(p.awb) + '"' + (ui.sel.has(p.awb) && !lock ? " checked" : "") + (pend || lock ? " disabled" : "") + ' aria-label="Select ' + esc(p.awb) + '">' : "";
    /* 2 Dec 2026 (audit item 77): the two legs are told apart by words, not
       colour, in the merchant's own terms (Out / Back): OUT = deliver the new
       item and take back the old one; BACK = take the old item to the shop. */
    var tag = p.meta.swapLeg === "out" ? '<p class="swaptag"><b>NOVA SWAP · OUT</b> · Deliver the new item, take back the old one' + (p.meta.swapPairAwb ? ' · Back AWB <b>' + esc(p.meta.swapPairAwb) + '</b>' : '') + '</p>' :
              p.meta.swapLeg === "back" ? '<p class="swaptag back"><b>NOVA SWAP · BACK</b> · Take the old item back to ' + esc(p.shipper && p.shipper.name || "the merchant") + (p.meta.swapPairAwb ? ' · Out AWB <b>' + esc(p.meta.swapPairAwb) + '</b>' : '') + '</p>' :
              isReturn(p) ? '<p class="swaptag back">RETURN · going back to ' + esc(p.shipper && p.shipper.name || "the shipper") + '</p>' :
              /* Nova Recover: a support agent phoned the customer after a refusal and they agreed to take it. */
              (p.meta.recover && p.meta.recover.by && !p.meta.recover.rebookedAs) ? '<p class="swaptag">NOVA RECOVER · customer agreed on the phone' +
                (p.meta.recover.date ? ' · deliver ' + esc(p.meta.recover.date) : '') + (p.meta.recover.note ? ' · ' + esc(p.meta.recover.note) : '') + '</p>' : "";
    /* What the customer tapped on their tracking page (9 Oct 2026). Shown as
       they said it, with the time; the office has not changed the parcel. */
    var cr = p.customerReply, crSay = cr ? ({
      home_today:    ["Customer says: home today", "Customer ne kaha: aaj ghar par hoon"],
      tomorrow:      ["Customer asked: deliver tomorrow", "Customer ne kaha: kal deliver karein"],
      call_first:    ["Customer asked: call first", "Customer ne kaha: pehle call karein"],
      wrong_address: ["Customer says the address is wrong", "Customer ne kaha: address ghalat hai"] })[cr.choice] : null;
    var crWhen = ""; try { if (cr && cr.at) crWhen = new Date(cr.at).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }); } catch (e) {}
    if (crSay) tag += '<p class="swaptag custsay">' + esc(LANG === "ur" ? crSay[1] : crSay[0]) + (cr.note ? ' · ' + esc(cr.note) : '') + (crWhen ? ' · ' + esc(crWhen) : '') + '</p>';
    /* What the shop wrote when booking (printed on the label, never shown
       here until 14 Oct 2026): whether the customer may open it before
       paying, fragile, and the shop's own note. */
    if (p.bucket === "station" || p.bucket === "out") {
      var sn = [], open = String(p.meta.allowOpen || ""), note = String(p.meta.comments || "").trim();
      if (open === "Yes") sn.push('<b class="open-yes">' + esc(t("mayOpen")) + '</b>'); else if (open === "No") sn.push('<b class="open-no">' + esc(t("noOpen")) + '</b>');
      if (String(p.meta.fragile || "") === "Yes" && !/fragile/i.test(note)) sn.push(esc(t("fragile")));
      if (note) sn.push(esc(t("shopNote")) + ': ' + esc(note.slice(0, 180)));
      if (sn.length) tag += '<p class="shopnote">' + sn.join(' · ') + '</p>';
    }
    var money2 = (isReturn(p) || p.meta.swapLeg === "back") ? (LANG === "ur" ? "Shipper ko wapsi · kuch collect nahi karna" : "Return to shipper · collect nothing") : p.cod > 0 ? (pay.conflict ? '<span class="error-text">COD/prepaid conflict — marked Prepaid. Call the office.</span>' : "COD " + money(p.cod)) : "Prepaid · collect nothing";
    var att = Number(p.attempts || 0), attTxt = att ? (att + " " + t("attempts") + (att > 1 ? (LANG === "ur" ? "" : "s") : "")) : "";
    var route = (p.origin || "") + " → " + (p.city || "");
    var ageD = Math.floor((Date.now() - R.timestamp(p.statusSince)) / 864e5);
    var age = isFinite(ageD) && ageD >= 1 ? (ageD + (LANG === "ur" ? " din" : (ageD === 1 ? " day" : " days"))) : "";
    var body = '<div class="parcel-head">' + sel + '<b class="awb">' + esc(p.awb) + '</b><span class="status">' + esc(p.status) + '</span></div>' + tag +
      (vn ? '<p class="vnote">\ud83c\udf99 ' + esc(vn === "review" ? "Voice note not accepted. See saved actions on Home." : t("voicePending")) + '</p>' : '') +
      '<p><b>' + esc(c.name || "Name not recorded") + '</b><br>' + esc(c.address || "Address missing. Call the office.") + (c.phone ? '<br>' + esc(c.phone) : "") + '</p>' +
      '<p class="meta-line">' + esc(route) + (age ? ' · <b class="' + (ageD >= 3 ? 'age-old' : '') + '">' + esc(age) + '</b>' : '') + (attTxt ? ' · ' + esc(attTxt) : '') + (p.meta.weight ? ' · ' + esc(p.meta.weight) : '') + (p.exception ? ' · ' + esc(p.exception) : '') + '</p>' +
      (p.heldBy && p.bucket === "out" ? '<p class="meta-line">Was with ' + esc(p.heldBy) + ' — now yours</p>' : '') +
      (p.outside ? '<p class="meta-line error-text">Outside your cities — call the office before delivering.</p>' : '') +
      (lock ? '<p class="meta-line error-text">' + esc(lock) + '</p>' : '') +
      (p.bucket === "station" && !lock && laterDay(p) ? '<p class="meta-line">' + esc(LANG === "ur" ? "Customer ne " + dayLabel(laterDay(p)) + " ka kaha — pehle bhi le ja sakte hain" : "Customer asked for " + dayLabel(laterDay(p)) + " — you can still take it out") + '</p>' : '') +
      '<div class="moneyline">' + money2 + '</div>';
    if (opts.contacts && (validPhone || c.address)) {
      var wa = call.replace(/^\+/, "");
      body += '<div class="contacts">' +
        (validPhone ? '<a class="call" href="tel:' + esc(call) + '">' + esc(t("call")) + '</a><a class="call" href="https://wa.me/' + esc(wa) + '?text=' + esc(encodeURIComponent(waText(p, pay))) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
        (c.address ? '<a class="call" href="' + esc(typeof R.directionsUrl === "function" ? R.directionsUrl(c.address, c.city)
          : "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(c.address + ", " + (c.city || ""))) + '" target="_blank" rel="noopener">' + esc(t("directions")) + '</a>' : '') + '</div>';
    }
    if (pend) body += '<p class="pending-label">' + esc(t("saved")) + '</p>';
    else if (opts.outcomes) body += '<div class="actions">' + outcomeButtons(p, pay) + '</div>';
    else if (opts.takeout && !lock) body += '<div class="actions"><button class="btn" type="button" data-write data-takeout="' + esc(p.awb) + '">' + esc(t("takeOut")) + '</button></div>';
    var search = [p.awb, c.name, c.phone, c.address, p.city, p.origin, p.consignee, CITY_WORDS[p.city] || ""].join(" ").toLowerCase();
    return '<article class="parcel' + (pend ? ' pending' : '') + (ui.sel.has(p.awb) && !lock ? ' picked' : '') + '" data-awb="' + esc(p.awb) + '" data-search="' + esc(search) + '">' + body + '</article>';
  }
  function outcomeButtons(p, pay) {
    if (p.meta.swapLeg === "out" && p.status === "Parcel out for delivery")
      return '<button class="btn" data-write data-swap="exchanged" data-awb="' + esc(p.awb) + '">' + esc(t("exchange")) + '</button><button class="btn secondary" data-write data-swap="failed" data-awb="' + esc(p.awb) + '">' + esc(t("cantExchange")) + '</button>';
    if (p.status === "Return out for delivery")
      return '<button class="btn" data-write data-act="delivered" data-awb="' + esc(p.awb) + '">' + esc(t("returned")) + '</button><button class="btn secondary" data-write data-act="not_available" data-awb="' + esc(p.awb) + '">' + esc(t("notAvailable")) + '</button>';
    var att = Number(p.attempts || 0);
    /* 10 Dec 2026: the one-reattempt rule (3 Oct) is gone; only the 3-times-out limit stays. */
    var raUsed = false;
    return '<button class="btn" data-write data-act="delivered" data-awb="' + esc(p.awb) + '"' + (pay.conflict ? ' data-blocked disabled' : '') + '>' + esc(t("delivered")) + '</button>' +
      (att < 3 && !raUsed ? '<button class="btn secondary" data-write data-act="reattempt" data-awb="' + esc(p.awb) + '">' + esc(t("reattempt")) + '</button>' : '') +
      '<button class="btn danger" data-write data-act="refused" data-awb="' + esc(p.awb) + '">' + esc(t("refused")) + '</button>' +
      '<button class="btn secondary" data-write data-act="not_available" data-awb="' + esc(p.awb) + '">' + esc(t("notAvailable")) + '</button>' +
      (att >= 3 ? '<p class="sla-note">3 attempts done. Mark Refused so it goes back.</p>'
        : raUsed ? '<p class="sla-note">' + esc(LANG === "ur" ? "Reattempt ho chuka — deliver karein ya Refused / Not available lagayein." : "Already reattempted once. Deliver it, or mark Refused or Not available.") + '</p>' : '');
  }
  function empty() { return '<p class="empty">' + esc(t("nothing")) + '</p>'; }
  /* A tracking number with its last four digits large: the part a rider reads and types. */
  function awbHtml(a) { a = String(a || ""); return '<span class="awbx">' + esc(a.slice(0, -4)) + '<b>' + esc(a.slice(-4)) + '</b></span>'; }
  function selectAllBtn(scope, awbs) {
    if (!awbs.length) return "";
    return '<button class="btn secondary selall" type="button" data-selall="' + esc(scope) + '" data-awbs="' + esc(awbs.join(",")) + '">' + esc(t("selectAll")) + ' (' + awbs.length + ')</button>';
  }

  /* ---- render ------------------------------------------------------------ */
  /* Today (19 Oct 2026): every status this rider set today, newest first, and
     for Refused / Not available whether the voice note went. Fetched after the
     station so it can never hold up the main screen. */
  var TODAY = null;
  function loadToday() {
    try {
      Promise.resolve(sb.rpc("rider_today")).then(function (r) {
        if (r && !r.error && Array.isArray(r.data)) { TODAY = r.data; renderToday(); }
      }, function () {});
    } catch (_) {}
  }
  function renderToday() {
    var el = q("todayList"); if (!el) return;
    if (!TODAY) { el.innerHTML = ""; return; }
    if (!TODAY.length) { el.innerHTML = '<p class="empty">' + esc(t("noneToday")) + '</p>'; return; }
    /* 4 Nov 2026: each row opens to the address, phone, cash and shop
       (rider_today returns them), so a rider can check the cash in his pocket
       against what he marked Delivered. The total sits on top. */
    var cashOf = function (x) {
      var c = P.classify({ cod: Number(x.cod_amount || 0), paymentMode: x.payment_mode || "" });
      return { amt: Number(c.collectable != null ? c.collectable : (x.cod_amount || 0)) || 0, conflict: !!c.conflict };
    };
    var seenD = {}, nD = 0, sumD = 0;
    TODAY.forEach(function (x) { if (x.to_status === "Delivered" && !seenD[x.awb]) { seenD[x.awb] = 1; nD++; sumD += cashOf(x).amt; } });
    var head = nD ? '<p class="today-sum">' + esc(LANG === "ur" ? nD + " deliver kiye · COD " + money(sumD) + " aap ke paas hona chahiye" : nD + " delivered today · COD " + money(sumD) + " should be with you") + '</p>' : "";
    el.innerHTML = head + TODAY.map(function (x) {
      var tm = ""; try { tm = new Date(x.changed_at).toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Karachi" }); } catch (_) {}
      var v = x.voice === "sent" ? '<span class="tg ok">' + esc(t("voiceSent")) + '</span>' : x.voice === "skipped" ? '<span class="tg warn">' + esc(t("voiceSkipped")) + '</span>' : x.voice === "missing" ? '<span class="tg bad">' + esc(t("voiceMissing")) + '</span>' : "";
      var vrec = x.voice === "missing" && voiceOn() && !VOICE.pending[String(x.awb).toUpperCase()] ? '<p><button type="button" class="btn secondary" data-vrec="' + esc(x.awb) + '" data-vstatus="' + esc(x.to_status) + '">🎙 ' + esc(t("voiceRecordNow")) + '</button></p>' : "";
      var key = x.awb + "|" + x.changed_at, call = R.phone(x.phone || ""), ok = /^\+?\d{9,15}$/.test(call), cs = cashOf(x);
      var cash = /return/i.test(x.to_status || "") ? (LANG === "ur" ? "Wapsi · kuch collect nahi" : "Return · nothing to collect")
        : cs.amt > 0 ? (x.to_status === "Delivered" ? (LANG === "ur" ? "COD liya: " : "COD collected: ") : "COD ") + money(cs.amt)
        : (LANG === "ur" ? "Paid · kuch collect nahi" : "Prepaid · nothing to collect");
      return '<details class="today-row" data-today="' + esc(key) + '"' + (ui.openToday[key] ? " open" : "") + '><summary><span class="today-t">' + esc(tm) + '</span><span class="today-m"><b>' + esc(x.awb) + '</b> ' + esc(x.to_status) +
        '<small>' + esc([x.consignee, x.city].filter(Boolean).join(" · ") + (cs.amt > 0 && x.to_status === "Delivered" ? " · " + money(cs.amt) : "")) + '</small></span>' + v + '</summary>' +
        '<div class="man-more today-more"><p>' + esc(x.address || (LANG === "ur" ? "Address nahi hai." : "Address missing.")) + (x.city ? ', ' + esc(x.city) : '') + '</p>' +
        (x.phone ? '<p>' + (ok ? '<a class="man-call" href="tel:' + esc(call) + '">\u260e ' + esc(x.phone) + '</a>' : esc(x.phone)) + '</p>' : '') +
        '<p class="moneyline' + (cs.conflict ? ' error-text' : '') + '">' + esc(cash) + (cs.conflict ? ' · ' + esc(LANG === "ur" ? "COD/prepaid ka masla, office ko batayein" : "COD/prepaid conflict, tell the office") : '') + '</p>' +
        (x.shop ? '<p class="meta-line">' + esc((LANG === "ur" ? "Shop: " : "Shop: ") + x.shop) + '</p>' : '') + '</div></details>' + vrec;
    }).join("");
  }
  /* 6 Nov 2026: N8530344 and N9830081 were in Naveed's hand, but the office
     had marked them "Out of service area" (Daultala, Wah Cantt), which takes
     a parcel off every rider list, and the app only said "Not at your
     station". The owner: keep the status, but show them. Read only, with the
     office's reason; the app offers no action on them. */
  var OOA = null;
  function loadOoa() {
    try {
      Promise.resolve(sb.rpc("rider_out_of_area")).then(function (r) {
        if (r && !r.error && Array.isArray(r.data)) { OOA = r.data; renderOoa(); if (ui.view === "process") { try { procPaint(); } catch (_) {} } }
      }, function () {});
    } catch (_) {}
  }
  function renderOoa() {
    var el = q("ooaList"); if (!el) return;
    if (!OOA || !OOA.length) { el.innerHTML = ""; return; }
    el.innerHTML = '<h2 class="sec-h"><span>' + esc(LANG === "ur" ? "Office ne service area se bahar kaha" : "Office marked out of service area") + '</span><b class="segn">' + OOA.length + '</b></h2>' +
      '<p class="sub">' + esc(LANG === "ur" ? "Yeh parcel aap ke paas ho sakte hain. Kuch karne se pehle office ko call karein." : "These may be with you. Keep them safe and call the office before doing anything with them.") + '</p>' +
      '<div class="today-list">' + OOA.map(function (x) {
        var d = ""; try { d = new Date(x.changed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Karachi" }); } catch (_) {}
        var key = "ooa|" + x.awb, call = R.phone(x.phone || ""), ok = /^\+?\d{9,15}$/.test(call);
        var c = P.classify({ cod: Number(x.cod_amount || 0), paymentMode: x.payment_mode || "" });
        var amt = Number(c.collectable != null ? c.collectable : (x.cod_amount || 0)) || 0;
        return '<details class="today-row" data-today="' + esc(key) + '"' + (ui.openToday[key] ? " open" : "") + '><summary><span class="today-t">' + esc(d) + '</span><span class="today-m"><b>' + esc(x.awb) + '</b> ' +
          '<small>' + esc([x.consignee, x.city].filter(Boolean).join(" · ")) + '</small></span><span class="tg bad">' + esc(LANG === "ur" ? "Area se bahar" : "Out of area") + '</span></summary>' +
          '<div class="man-more today-more"><p>' + esc(x.address || (LANG === "ur" ? "Address nahi hai." : "Address missing.")) + (x.city ? ', ' + esc(x.city) : '') + '</p>' +
          (x.phone ? '<p>' + (ok ? '<a class="man-call" href="tel:' + esc(call) + '">\u260e ' + esc(x.phone) + '</a>' : esc(x.phone)) + '</p>' : '') +
          '<p class="moneyline">' + esc(amt > 0 ? "COD " + money(amt) : (LANG === "ur" ? "Paid" : "Prepaid")) + '</p>' +
          '<p class="error-text">' + esc((LANG === "ur" ? "Office: " : "Office: ") + (x.reason || (LANG === "ur" ? "wajah nahi likhi" : "no reason written"))) + '</p>' +
          (x.shop ? '<p class="meta-line">' + esc("Shop: " + x.shop) + '</p>' : '') + '</div></details>';
      }).join("") + '</div>';
  }
  function render() {
    if (!data.rider) return;
    try { renderOoa(); } catch (_) {}
    paintWords();
    var cities = (data.rider.cities || []).join(" + ") || "No city set";
    q("riderName").textContent = data.rider.name || "My station";
    q("routeName").textContent = cities;
    var pick = inBucket("pickup"), inc = inBucket("incoming"), st = inBucket("station"), out = inBucket("out"), tr = inBucket("transit"), done = inBucket("done");
    var waitHub = inc.filter(hubWait); inc = inc.filter(function (p) { return !hubWait(p); });
    var pend = pendingAwbs(), free = function (list) { return list.filter(function (p) { return !pend.has(p.awb.toUpperCase()) && !outLock(p); }); };
    (function prune() {
      var want = { collect: "pickup", receive: "incoming", station: "station", transit: "transit" }[scopeNow()];
      var ok = new Set(data.parcels.filter(function (p) { return p.bucket === want && !pend.has(p.awb.toUpperCase()) && !outLock(p); }).map(function (p) { return p.awb; }));
      Array.from(ui.sel).forEach(function (a) { if (!ok.has(a)) ui.sel.delete(a); });
      if (!ui.sel.size) ui.selScope = "";
    })();
    q("homePickup").textContent = pick.length + " " + t("toCollect");
    q("homeDelivery").textContent = (inc.length ? inc.length + " " + t("incoming") + " · " : "") + st.length + " " + t("atStation") + " · " + out.length + " " + t("outNow");
    q("pickupHelp").textContent = t("pickupHelp", { city: cities });
    q("nArriving").textContent = inc.length; q("nStation").textContent = st.length; q("nOut").textContent = out.length;
    q("homeTransit").textContent = tr.length + " " + t("toSend");
    var deliveredToday = done.filter(function (p) { return R.day(R.deliveredAt(p)) === today(); });
    q("stats").innerHTML = stat(t("doneToday"), deliveredToday.length) + stat(t("outTab"), out.length) + stat(t("cashToHand"), data.cash ? money(data.cash.net) : LANG === "ur" ? "Pata nahi" : "Unavailable", true) +
      (data.route ? stat(t("distToday"), kmText(data.route.km)) : "");
    renderRoute();
    /* 21 Oct 2026 audit: 17 refusals the rider cannot act on filled Home and
       pushed "What you marked today" 5,000 px down. They are one line now;
       only parcels the rider can do something about are listed. */
    var onShipper = st.filter(function (p) { return p.status === "Refused" || p.status === "Consignee not available"; });
    var attn = st.filter(function (p) { return Number(p.attempts || 0) >= 2 && onShipper.indexOf(p) < 0; }).concat(out.filter(function (p) { return payment(p).conflict; }));
    var waitLine = onShipper.length ? '<p class="attn-line">' + esc(t("waitShipper", { n: onShipper.length })) + ' <button type="button" class="linkish" data-goto="parcels:rf">' + esc(t("seeThem")) + ' ›</button></p>' : "";
    q("attentionList").innerHTML = (waitLine + attn.map(function (p) { return card(p); }).join("")) || '<p class="empty">All clear.</p>';

    // Pickup: grouped by shipper. A shipper whose address is in another city
    // goes last, with a warning instead of "Select all".
    var myCities = (data.rider.cities || []).map(function (c) { return c.toLowerCase(); });
    var groups = {}, odd = {};
    pick.forEach(function (p) { var k = p.client_id || "?"; (groups[k] = groups[k] || []).push(p); });
    /* An older rider-core.js kept by the phone has no wrongCity: no warning, never a blank screen. */
    Object.keys(groups).forEach(function (k) { odd[k] = typeof R.wrongCity === "function" ? R.wrongCity((groups[k][0].shipper || {}).address, myCities) : ""; });
    q("collectList").innerHTML = Object.keys(groups).sort(function (x, y) { return (odd[x] ? 1 : 0) - (odd[y] ? 1 : 0); }).map(function (k) {
      var list = groups[k], s = list[0].shipper || {}, ph = R.phone(s.phone), okPh = /^\+?\d{9,15}$/.test(ph);
      return '<section class="shipper' + (odd[k] ? ' odd-city' : '') + '"><div class="shipper-head"><div><b>' + esc(s.name || "Shipper") + '</b><small>' + esc(s.address || "") + '</small></div>' +
        (okPh ? '<a class="call" href="tel:' + esc(ph) + '">' + esc(t("call")) + '</a>' : '') + '</div>' +
        (odd[k] ? '<p class="wrong-city" role="alert">' + esc(t("wrongCity", { looks: odd[k], city: cities })) + '</p>'
          : (function () {
              /* 2 Dec 2026: the shop hands over 44 of the 48 booked. One button
                 marked all 48, and ticking 44 cards one by one took forever.
                 A ticked list above the button: all ticked to start, untick
                 what the shop did not give, and the button marks the rest. */
              var freeList = free(list), ids = freeList.map(function (p) { return p.awb; });
              if (!ids.length) return "";
              var on = ids.filter(function (a) { return !ui.pickOff.has(a); });
              return '<details class="pick-list" data-pick-shop="' + esc(k) + '"' + (ui.pickOpen[k] ? " open" : "") + '><summary data-pick-sum>' + esc(t("pickChoose", { n: on.length, all: ids.length })) + '</summary>' +
                '<div class="pick-tools"><button type="button" class="linkish" data-pick-set="all">' + esc(t("pickAll")) + '</button><button type="button" class="linkish" data-pick-set="none">' + esc(t("pickNone")) + '</button></div>' +
                '<ol>' + freeList.map(function (p) {
                  return '<li><label><input type="checkbox" data-pick-awb="' + esc(p.awb) + '"' + (ui.pickOff.has(p.awb) ? "" : " checked") + '>' +
                    '<span class="pa">' + esc(p.awb) + '</span><span class="who">' + esc([p.consignee, p.city].filter(Boolean).join(" · ")) + '</span></label></li>';
                }).join("") + '</ol></details>' +
                '<button class="btn full" type="button" data-write data-collect-awbs="' + esc(on.join(",")) + '" data-collect-all="' + ids.length + '"' + (on.length ? "" : " disabled data-blocked") + '>' + esc(on.length ? t("collectN", { n: on.length }) : t("pickNoneMsg")) + '</button>';
            })()) +
          list.map(function (p) { return card(p, {}); }).join("") + '</section>';
    }).join("") || empty();

    // Arriving (Delivery): batches + parcels on their way here from another city
    var batches = (data.batches || []).filter(function (b) { return myCities.indexOf(String(b.to_city).toLowerCase()) > -1; });
    q("batchList").innerHTML = batches.map(function (b) {
      var got = (b.received || []).length, all = (b.awbs || []).length;
      var awaiting = (b.awbs || []).filter(function (a) { return (b.received || []).indexOf(a) < 0; });
      /* The card used to say only "0 / 11 received": a rider pressing Select all
         could not see which tracking numbers he was about to confirm. */
      var rows = (b.awbs || []).map(function (a) {
        var p = inc.filter(function (x) { return x.awb === a; })[0], state = (b.received || []).indexOf(a) > -1 ? "stReceived" : !p ? "stElsewhere" : ui.sel.has(a) ? "stSelected" : "stWaiting";
        var any = p || data.parcels.filter(function (x) { return x.awb === a; })[0];   /* a received one is now At station: still show whose it is */
        return '<li class="' + state + '">' + awbHtml(a) + '<span class="who">' + esc(any ? any.consignee : "") + '</span><span class="st">' + esc(t(state)) + '</span></li>';
      }).join("");
      return '<article class="parcel batch"><div class="parcel-head"><b>' + esc(biltyName(b)) + '</b><span class="status">' + esc(biltyState(b)) + '</span></div><p>' + esc(b.from_city) + ' → ' + esc(b.to_city) + ' · ' + esc(b.reference || "") + '<br>' + got + ' / ' + all + ' received</p>' +
        (got && awaiting.length ? '<p class="meta-line error-text">Not arrived yet: ' + esc(awaiting.join(", ")) + '</p>' : '') +
        '<details class="batch-awbs" data-batch="' + esc(b.code) + '"' + (ui.openBatch[b.code] ? " open" : "") + '><summary>' + esc((Number(all) === 1 ? t("showAwb1") : t("showAwbs", { n: all }))) + '</summary><ol>' + rows + '</ol></details>' +
        selectAllBtn("receive", awaiting.filter(function (a) { return inc.some(function (p) { return p.awb === a && !pend.has(a); }); })) + '</article>';
    }).join("");
    q("receiveList").innerHTML = (inc.length ? selectAllBtn("receive", free(inc).map(function (p) { return p.awb; })) : "") + (inc.map(function (p) { return card(p, { select: true }); }).join("") || empty());

    // Delivery
    /* Real data, 29 Sep: 15 refusals in Lahore up to 16 days old, 13 in
       Islamabad/Rawalpindi up to 21 days, mixed in with parcels that arrived
       today. Ready-to-deliver first; refusals after, oldest first, so a
       rider building today's run does not scroll past a fortnight of
       "Refused". */
    /* 10 Dec 2026 (Aisha): one heading per status. Arrived at station, Out for
       delivery, Reattempt, Consignee not available, Refused, Delivered. Each
       heading lists only parcels in that status, with only that status's
       actions. A Reattempt goes straight back out for delivery: no early-day
       question, no one-reattempt limit (only 3 times out). */
    var byStatus = function (s) { return st.filter(function (p) { return p.status === s; }).sort(function (x, y) { return R.timestamp(x.statusSince) - R.timestamp(y.statusSince); }); };
    var reL = byStatus("Reattempt"), naL = byStatus("Consignee not available"), rfL = byStatus("Refused");
    var arrived = st.filter(function (p) { return reL.indexOf(p) < 0 && naL.indexOf(p) < 0 && rfL.indexOf(p) < 0; });
    var ready = arrived.filter(function (p) { return !outLock(p); }), notReady = arrived.filter(function (p) { return outLock(p); });
    var freeIds = function (list) { return list.filter(function (p) { return !pendingAwbs().has(p.awb.toUpperCase()) && !outLock(p); }).map(function (p) { return p.awb; }); };
    q("stationList").innerHTML = (arrived.length ? "" : empty()) +
      (ready.length ? selectAllBtn("station", freeIds(ready)) + ready.map(function (p) { return card(p, { contacts: true, select: true, takeout: true }); }).join("") : "") +
      (notReady.length ? '<h3 class="grp">' + esc(LANG === "ur" ? "Abhi nahi ja sakte" : "Can\u2019t go out now") + " (" + notReady.length + ")</h3>" + notReady.map(function (p) { return card(p, { contacts: true }); }).join("") : "");
    q("reList").innerHTML = reL.length ? selectAllBtn("station", freeIds(reL)) + reL.map(function (p) { return card(p, { contacts: true, select: true, takeout: true }); }).join("") : empty();
    q("naList").innerHTML = naL.map(function (p) { return card(p, { contacts: true }); }).join("") || empty();
    q("rfList").innerHTML = rfL.map(function (p) { return card(p, { contacts: true }); }).join("") || empty();
    q("nStation").textContent = arrived.length; q("nRe").textContent = reL.length; q("nNa").textContent = naL.length; q("nRf").textContent = rfL.length;
    q("outList").innerHTML = out.map(function (p) { return card(p, { outcomes: true, contacts: true }); }).join("") || empty();
    q("doneList").innerHTML = deliveredToday.map(function (p) { return card(p); }).join("") || empty();

    // Transit: grouped by where it is going
    var tg = {};
    /* RIDER-012: a batch leaves ONE station. A two-city rider (Islamabad +
       Rawalpindi) gets one group per station and destination. */
    /* 27 Oct 2026: a parcel waiting at the Lahore hub leaves from the hub, not from its pickup city. */
    tr.forEach(function (p) { var ret = p.status === "Ready for return", from = ret ? p.city : ((p.meta && p.meta.atHub) || p.origin), to = nextStop(p);
      var k = (ret ? "R" : "F") + "|" + from + "|" + to; (tg[k] = tg[k] || []).push(p); });
    var multi = (data.rider.cities || []).length > 1;
    q("transitGroups").innerHTML = Object.keys(tg).sort().map(function (k) {
      var bits = k.split("|"), ret = bits[0] === "R", from = bits[1], to = bits[2], list = tg[k], ids = free(list).map(function (p) { return p.awb; });
      /* going to the hub: say which cities are inside, so nobody thinks Islamabad parcels are "lost" in a Lahore bilty */
      var fin = {}; list.forEach(function (p) { if (!ret && String(p.city).toLowerCase() !== String(to).toLowerCase()) fin[p.city] = (fin[p.city] || 0) + 1; });
      var finTxt = Object.keys(fin).sort().map(function (c) { return c + " " + fin[c]; }).join(" · ");
      var open = openBilties(from, to, ret)[0];
      return '<section class="shipper"><div class="shipper-head"><div><b>' + (multi ? esc(from) + " \u2192 " : "") + esc(LANG === "ur" ? (ret ? "Wapsi: " : "") + to + " bhejna hai" : (ret ? "Returns to " : "To ") + to) + ' (' + list.length + ')</b>' +
        (finTxt ? '<small class="via-line">' + esc((LANG === "ur" ? "Andar: " : "Inside: ") + finTxt + (LANG === "ur" ? " · " + to + " hub aage bhejega" : " · " + to + " hub sends them on")) + '</small>' : '') +
        (open ? '<small class="via-line">' + esc((LANG === "ur" ? "Khuli bilty: #" : "Open bilty: #") + open.bilty_no + " (" + (open.awbs || []).length + ")") + '</small>' : '') + '</div>' +
        (ids.length ? '<button class="btn" type="button" data-write data-sendall="' + esc(to) + '" data-awbs="' + esc(ids.join(",")) + '">' + esc(t("sendN", { n: ids.length, city: to })) + '</button>' : '') + '</div>' +
        list.map(function (p) { return card(p, {}); }).join("") + '</section>';
    }).join("") || empty();
    renderManifests(inc, myCities, waitHub);
    /* 3 Nov 2026: counts beside each section heading, rider ID, cash total on the fold */
    q("hTransit").textContent = tr.length; q("hCollect").textContent = pick.length; q("nDone").textContent = deliveredToday.length;
    var rid = String(riderId || data.rider.id || "").replace(/-/g, "").slice(0, 8).toUpperCase();
    q("riderIdLine").innerHTML = '<b>' + esc(data.rider.name || "Rider") + '</b> · ' + esc((LANG === "ur" ? "Rider ID " : "Rider ID ") + rid) + ' · ' + esc(cities) +
      '<small>' + esc(LANG === "ur" ? "Jo bhi aap yahan lagate hain, isi ID par save hota hai." : "Everything you mark here is saved under this ID.") + '</small>';
    q("cashFoldNet").textContent = data.cash ? money(data.cash.net) : "";
    q("sentList").innerHTML = (data.batches || []).filter(function (b) { return b.from_city && myCities.indexOf(String(b.from_city).toLowerCase()) > -1; }).map(function (b) {
      return '<article class="parcel batch"><div class="parcel-head"><b>' + esc(biltyName(b)) + '</b><span class="status">' + esc(biltyState(b)) + '</span></div><p>' + esc(b.from_city + " \u2192 " + b.to_city) + ' · ' + (b.awbs || []).length + (LANG === "ur" ? " parcel" : " parcels") + (b.reference && b.reference !== "Head office dispatch" ? ' · ' + esc(b.reference) : '') + '</p></article>';
    }).join("") || empty();

    renderCash(); paintView(); applySearch(); paintQueue(); paintBar(); controls();
    document.querySelectorAll("[data-blocked]").forEach(function (b) { b.disabled = true; });
    geoSync(); paintGeo();
  }
  /* 3 Nov 2026: one card per sack. The old Arriving tab added every open
     sack together (13 sent one day + 11 the next showed "24"), so a rider
     could not tell what was in the sack in front of him. Each manifest now
     shows its own count, its sent day, and receives in one tap (the check
     dialog still lets him untick what did not come). Parcels on the way with
     no open sack for this station are listed last. */
  /* 4 Nov 2026: Naveed asked to see what is coming before it arrives. Every
     tracking number in an arriving list opens to the customer, address,
     phone, cash and shop, and says where the parcel is right now (at the
     Lahore hub with Khalid, or in a sack on its way). */
  function manWhere(p) {
    var m = p.meta || {};
    if (m.atHub) return LANG === "ur" ? (m.atHub + " hub par " + (p.heldBy || "hub rider") + " ke paas, abhi aage nahi bheja") : ("At " + m.atHub + " hub with " + (p.heldBy || "the hub rider") + ", not sent on yet");
    var bn = m.biltyNo ? "#" + m.biltyNo : m.transitBatch;
    if (m.hub && m.transitBatch) return LANG === "ur" ? ("Bilty " + bn + " mein, " + m.hub + " hub ki taraf") : ("In bilty " + bn + ", on the way to " + m.hub + " hub");
    if (m.transitBatch) return LANG === "ur" ? ("Bilty " + bn + " mein") : ("In bilty " + bn);
    return "";
  }
  function manRow(a, p, inSack) {
    if (!p) return '<li class="man-li"><span class="awbx">' + esc(a) + '</span></li>';
    var c = where(p), call = R.phone(c.phone), ok = /^\+?\d{9,15}$/.test(call), w = inSack ? "" : manWhere(p);
    var cash = (isReturn(p) || p.meta.swapLeg === "back") ? (LANG === "ur" ? "Wapsi · kuch collect nahi karna" : "Return · collect nothing")
      : p.cod > 0 ? (LANG === "ur" ? "Collect " : "Collect ") + money(p.cod) : (LANG === "ur" ? "Paid · kuch collect nahi karna" : "Prepaid · collect nothing");
    var extra = [cash, p.meta.weight || "", p.shipper && p.shipper.name ? (LANG === "ur" ? "Shop: " : "Shop: ") + p.shipper.name : ""].filter(Boolean).join(" · ");
    return '<li class="man-li"><details class="man-awb" data-awb="' + esc(p.awb) + '"' + (ui.openAwb[p.awb] ? " open" : "") + '><summary><span class="awbx">' + esc(a) + '</span>' +
      '<span class="who">' + esc((c.name || "") + (p.city ? " · " + p.city : "")) + '</span></summary>' +
      '<div class="man-more"><p>' + esc(c.address || (LANG === "ur" ? "Address nahi hai. Office ko call karein." : "Address missing. Call the office.")) + (p.city ? ', ' + esc(p.city) : '') + '</p>' +
      (c.phone ? '<p>' + (ok ? '<a class="man-call" href="tel:' + esc(call) + '">☎ ' + esc(c.phone) + '</a>' : esc(c.phone)) + '</p>' : '') +
      '<p class="meta-line">' + esc(extra) + '</p>' + (w ? '<p class="man-where">' + esc(w) + '</p>' : '') + '</div></details></li>';
  }
  function renderManifests(inc, myCities, waitHub) {
    var host = q("manifestList"); if (!host) return;
    var pend = pendingAwbs(), seen = {};
    var incBy = {}; inc.forEach(function (p) { incBy[p.awb.toUpperCase()] = p; });
    var cards = (data.batches || []).filter(function (b) { return myCities.indexOf(String(b.to_city).toLowerCase()) > -1 && b.status !== "Joined" && b.status !== "Emptied"; })
      .sort(function (x, y) { return String(x.sent_at || "").localeCompare(String(y.sent_at || "")); })
      .map(function (b) {
        var rec = (b.received || []).map(function (a) { return String(a).toUpperCase(); });
        var all = (b.awbs || []).map(function (a) { return String(a).toUpperCase(); });
        var waiting = all.filter(function (a) { return rec.indexOf(a) < 0 && incBy[a]; });
        /* 11 Dec 2026: only the ones this bilty still waits for. A parcel the bilty says
           arrived but the station still shows as incoming falls to the loose card, where
           the rider sees it, instead of vanishing from both lists. */
        all.forEach(function (a) { if (rec.indexOf(a) < 0) seen[a] = true; });
        if (!waiting.length) return "";
        var ready = waiting.filter(function (a) { return !pend.has(a); });
        var onward = waiting.filter(function (a) { var p = incBy[a]; return p && myCities.indexOf(String(p.city).toLowerCase()) < 0 && p.status !== "Return in transit"; }).length;
        var sent = ""; try { sent = new Date(b.sent_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Karachi" }); } catch (_) {}
        var rows = waiting.map(function (a) { return manRow(a, incBy[a], true); }).join("");
        return '<article class="parcel batch manifest"><div class="parcel-head"><b>' + esc(biltyName(b)) + '</b><span class="status">' + esc((LANG === "ur" ? "Bheja: " : "Sent ") + sent) + '</span></div>' +
          '<p class="man-line"><b>' + waiting.length + '</b> ' + esc(LANG === "ur" ? "receive karne hain" : "to receive") + (rec.length ? ' · ' + rec.length + ' ' + esc(LANG === "ur" ? "aa chuke" : "already received") : '') +
          (onward ? ' · ' + onward + ' ' + esc(LANG === "ur" ? "aage bhejne wale" : "to send on") : '') + '<br><small>' + esc(b.from_city + " \u2192 " + b.to_city + (b.reference && b.reference !== "Head office dispatch" ? " · " + (LANG === "ur" ? "parchi " : "slip ") + b.reference : "") + (b.sent_by ? " · " + b.sent_by : "")) + '</small></p>' +
          '<details class="batch-awbs" data-batch="' + esc(b.code) + '"' + (ui.openBatch[b.code] ? " open" : "") + '><summary>' + esc((Number(waiting.length) === 1 ? t("showAwb1") : t("showAwbs", { n: waiting.length }))) + '</summary><ol>' + rows + '</ol></details>' +
          (ready.length ? '<button class="btn full" type="button" data-write data-recv-awbs="' + esc(ready.join(",")) + '">' + esc(t("receiveN", { n: ready.length })) + '</button>' : '<p class="pending-label">' + esc(t("saved")) + '</p>') + '</article>';
      }).filter(Boolean);
    var loose = inc.filter(function (p) { return !seen[p.awb.toUpperCase()]; }).concat(waitHub || []);
    if (loose.length) {
      var ids = loose.filter(function (p) { return !pend.has(p.awb.toUpperCase()) && !hubWait(p); }).map(function (p) { return p.awb; });
      /* Mostly hub parcels: still in Lahore, or in the Karachi sack to
         Lahore. Say where they are, nearest first, so the rider knows what
         to expect and ticks only what has physically arrived. */
      var atHubN = loose.filter(function (p) { return p.meta && p.meta.atHub; }).length, wayN = loose.length - atHubN;
      loose = loose.slice().sort(function (x, y) { return (y.meta && y.meta.atHub ? 1 : 0) - (x.meta && x.meta.atHub ? 1 : 0); });
      var hubName = (loose.filter(function (p) { return p.meta && (p.meta.atHub || p.meta.hub); })[0] || { meta: {} }).meta;
      hubName = hubName.atHub || hubName.hub || "";
      var looseSum = hubName ? (LANG === "ur"
          ? [atHubN ? atHubN + " " + hubName + " hub par" : "", wayN ? wayN + " " + hubName + " ki taraf raste mein" : ""].filter(Boolean).join(" · ")
          : [atHubN ? atHubN + " at " + hubName + " hub" : "", wayN ? wayN + " on the way to " + hubName : ""].filter(Boolean).join(" · "))
        : (LANG === "ur" ? "Yeh parcel aap ki taraf aa rahe hain magar kisi khuli bilty mein nahi." : "On their way to you, but not in an open bilty for your station.");
      if (hubName && !ids.length) looseSum += LANG === "ur" ? ". Jab " + hubName + " aage bhejega, yeh nayi bilty mein aap ko dikhenge." : ". When " + hubName + " sends them on, they show here in a new bilty.";
      cards.push('<article class="parcel batch manifest"><div class="parcel-head"><b>' + esc(hubName ? (LANG === "ur" ? "Hub se aane wale" : "Coming via " + hubName + " hub") : (LANG === "ur" ? "Baghair bilty" : "Not in a bilty")) + '</b><span class="status">' + loose.length + '</span></div>' +
        '<p class="man-line">' + esc(looseSum) + '<br><small>' + esc(LANG === "ur" ? "Parcel pohanchne par sirf wohi tick karein jo aap ke paas hain." : "When they reach you, tick only the ones you have.") + '</small></p>' +
        '<details class="batch-awbs" data-batch="__loose"' + (ui.openBatch.__loose ? " open" : "") + '><summary>' + esc((Number(loose.length) === 1 ? t("showAwb1") : t("showAwbs", { n: loose.length }))) + '</summary><ol>' + loose.map(function (p) { return manRow(p.awb, p); }).join("") + '</ol></details>' +
        (ids.length ? '<button class="btn full secondary" type="button" data-write data-recv-loose data-recv-awbs="' + esc(ids.join(",")) + '">' + esc(t("looseCheck", { n: ids.length })) + '</button>' : '') + '</article>');
    }
    host.innerHTML = cards.join("") || empty();
    q("hManifests").textContent = cards.length ? String(inc.length) : "0";
  }
  function stat(label, value, cash) { return '<div class="stat' + (cash ? ' money' : '') + '"><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong></div>'; }
  function kmText(v) { var n = Number(v || 0); return (n < 10 ? n.toFixed(1) : String(Math.round(n))) + " km"; }
  function clock(iso) {
    try { return new Date(R.timestamp(iso)).toLocaleTimeString("en-GB", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit", hour12: true }); } catch (_) { return ""; }
  }
  /* Today's stops from the server (nv_rider_route), the km from each stop
     to the one before, and a map of the last ten that have a place. */
  function renderRoute() {
    var el = q("routeBox"); if (!el) return;
    var rt = data.route, stops = rt && Array.isArray(rt.stops) ? rt.stops : [];
    el.classList.toggle("hidden", !stops.length);
    if (!stops.length) { el.innerHTML = ""; return; }
    var pts = stops.filter(function (s) { return s.lat != null && (!s.flag || s.flag === "same"); }).slice(-10);
    var map = pts.length > 1 ? "https://www.google.com/maps/dir/" + pts.map(function (s) { return Number(s.lat).toFixed(6) + "," + Number(s.lng).toFixed(6); }).join("/")
      : pts.length ? "https://www.google.com/maps/search/?api=1&query=" + Number(pts[0].lat).toFixed(6) + "," + Number(pts[0].lng).toFixed(6) : "";
    var rows = stops.slice().reverse().map(function (s) {
      var awbs = s.awbs || [], what = awbs.length > 2 ? awbs.length + " parcels" : awbs.join(", ");
      return '<li class="' + (s.flag ? "flag-" + esc(s.flag) : "") + '"><span class="rt-time">' + esc(clock(s.at)) + '</span><span class="rt-what"><b>' + esc(t("act_" + s.action)) + '</b> ' + esc(what) +
        (s.flag ? '<small>' + esc(t("flag_" + s.flag)) + '</small>' : '') + '</span><span class="rt-km">' + (s.km != null ? "+" + esc(kmText(s.km)) : "") + '</span></li>';
    }).join("");
    el.innerHTML = '<details data-route' + (ui.routeOpen ? " open" : "") + '><summary><b>' + esc(t("routeTitle")) + '</b><span>' + esc(t("routeSum", { n: stops.length, km: kmText(rt.km).replace(" km", "") })) + '</span></summary>' +
      '<ol class="route-list">' + rows + '</ol><p class="sub">' + esc(t("routeNote")) + '</p>' +
      (map ? '<a class="call" href="' + esc(map) + '" target="_blank" rel="noopener">' + esc(t("routeMap")) + '</a>' : '') + '</details>';
  }
  function renderCash() {
    var cash = data.cash;
    var mine = data.parcels.filter(function (p) { return p.status === "Delivered" && p.cod > 0 && p.rider_id === riderId; });
    /* 10 Dec 2026 (Aisha): Money tab. COD with you, less your expenses, is what you hand over. */
    var todayDone = data.parcels.filter(function (p) { return p.status === "Delivered" && p.rider_id === riderId && R.day(R.deliveredAt(p)) === today(); });
    var todayCod = todayDone.reduce(function (a, p) { return a + (Number(p.cod) > 0 && !payment(p).conflict ? Number(p.cod) : 0); }, 0);
    q("moneyToday").innerHTML = '<span>' + esc(t("todayCod")) + '</span><strong>' + esc(money(todayCod)) + '</strong><small>' + esc(t("todayCodN", { n: todayDone.length })) + '</small>';
    var line = function (k, v, cls) { return '<div class="mline' + (cls ? " " + cls : "") + '"><span>' + esc(t(k)) + '</span><b>' + esc(v) + '</b></div>'; };
    q("cashHero").innerHTML = cash ? '<div class="money-sum">' + line("codWithYou", money(cash.gross)) + line("lessExp", "\u2212 " + money(cash.expenses)) + line("toHand", money(cash.net), "big") +
        (Number(cash.pending) > 0 ? line("waitOffice", money(cash.pending), "wait") : "") + '</div>' +
        (cash.review ? '<p class="error-text">' + esc(LANG === "ur" ? "Kharche COD se zyada hain. Office se baat karein." : "Expenses are more than the COD. Talk to the office.") + '</p>' : "")
      : '<p class="empty">' + esc(LANG === "ur" ? "Cash ka hisaab load ho raha hai\u2026" : "Loading your cash\u2026") + '</p>';
    if (cash && data.rider && Number(data.rider.cash_limit) > 0 && cash.gross > Number(data.rider.cash_limit)) q("cashHero").insertAdjacentHTML("beforeend", '<p class="error-text">' + (LANG === "ur" ? "Cash aap ki limit se zyada hai: " : "Cash is over your limit of ") + money(data.rider.cash_limit) + esc(LANG === "ur" ? ". Aaj hi jama karwayein." : ". Hand it over today.") + '</p>');
    /* RIDER-001: these lists used to be filtered from the station view, which
       only carries the last 36 hours of deliveries, so they did not add up to
       the totals above them. The cash service now returns the rows itself. */
    var cashRow = function (x) {
      return '<article class="parcel cashrow"><div class="parcel-head"><b class="awb">' + esc(x.awb) + '</b><span class="status">' + esc(money(x.cod)) + '</span></div>' +
        '<p class="meta-line">' + esc(x.consignee || "") + ' · ' + esc(x.city || "") + (x.delivered_at ? ' · delivered ' + esc(R.day(x.delivered_at)) : '') + '</p></article>';
    };
    var handRows = cash && Array.isArray(cash.hand_rows) ? cash.hand_rows : null;
    q("cashList").innerHTML = handRows ? (handRows.map(cashRow).join("") || empty())
      : (mine.filter(function (p) { return !R.truth(p.meta.cashReceived) && p.meta.cashDepositStatus !== "pending_confirmation"; }).map(function (p) { return card(p); }).join("") || empty());
    q("cashPendingList").innerHTML = cash && Array.isArray(cash.pending_rows) ? (cash.pending_rows.map(function (d) {
        return '<article class="parcel cashrow"><div class="parcel-head"><b>' + esc(money(d.net)) + '</b><span class="status">' + esc(d.method || "Handover") + '</span></div>' +
          '<p class="meta-line">' + esc(String(d.parcels || 0)) + ' parcels' + (d.reference ? ' · ref ' + esc(d.reference) : '') + (d.at ? ' · ' + esc(R.day(d.at)) : '') + '</p>' +
          '<p class="meta-line">' + esc((d.awbs || []).join(", ")) + '</p></article>';
      }).join("") || empty()) : empty();
    q("cashHistoryList").innerHTML = cash && Array.isArray(cash.confirmed_rows) ? (cash.confirmed_rows.map(cashRow).join("") || empty()) : empty();
    q("expenseList").innerHTML = (cash && cash.expense_rows || []).filter(function (e) { return !R.truth(e.settled); }).map(function (e) { return '<article class="parcel"><b>' + esc(e.note || e.category) + ' &middot; ' + money(e.amount) + '</b><p>' + esc(e.category === "Other" ? "" : e.category) + '</p><small>' + esc(e.expenseDate) + (R.truth(e.settled) ? ' &middot; Settled' : ' &middot; Unsettled') + '</small></article>'; }).join("") || empty();
  }
  function paintView() {
    document.querySelectorAll(".view").forEach(function (el) { el.classList.toggle("hidden", el.id !== "view-" + ui.view); });
    document.querySelectorAll(".navbtn").forEach(function (b) { var on = b.dataset.view === ui.view; b.classList.toggle("active", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    q("searchRow").classList.toggle("hidden", ui.view !== "parcels");
    /* 10 Dec 2026 (Aisha): My parcels is one tab per status, not one long page. */
    var pt = q("pTabs");
    if (pt) {
      [["station", "nStation", "tStation"], ["out", "nOut", "tOut"], ["re", "nRe", "tRe"], ["na", "nNa", "tNa"], ["rf", "nRf", "tRf"], ["done", "nDone", "tDone"]].forEach(function (x) { var n = q(x[1]), b = q(x[2]); if (n && b) b.textContent = n.textContent; });
      pt.querySelectorAll("[data-ptab]").forEach(function (b) { var on = b.dataset.ptab === ui.ptab; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); });
      document.querySelectorAll("[data-psec]").forEach(function (el) { el.classList.toggle("on", el.dataset.psec === ui.ptab); });
    }
    if (ui.view === "process") { try { procPaint(); } catch (_) {} }
    q("deliveryReceive").classList.toggle("hidden", ui.tab.delivery !== "receive");
    q("deliveryStation").classList.toggle("hidden", ui.tab.delivery !== "station"); q("deliveryOut").classList.toggle("hidden", ui.tab.delivery !== "out");
    document.querySelectorAll("[data-tab]").forEach(function (b) { var p = b.dataset.tab.split(":"), on = ui.tab[p[0]] === p[1]; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); });
  }
  /* What a selection means depends on the screen it was made on. */
  function scopeNow() {
    if (ui.view === "pickup") return "collect";
    if (ui.view === "delivery" && ui.tab.delivery === "receive") return "receive";
    if (ui.view === "delivery" && ui.tab.delivery === "station") return "station";
    if (ui.view === "transit") return "transit";
    /* 4 Nov 2026: My parcels takes arrived parcels out (tick, Select all, or one tap). */
    if (ui.view === "parcels") return "station";
    return "";
  }
  function paintBar() {
    var scope = scopeNow();
    if (ui.selScope && ui.selScope !== scope) { ui.sel.clear(); ui.selScope = ""; }
    var n = ui.sel.size, bar = q("actionBar");
    if (!n || !scope) { bar.classList.add("hidden"); document.body.classList.remove("has-bar"); return; }
    var label = scope === "collect" ? t("collectN", { n: n }) : scope === "receive" ? t("receiveN", { n: n }) : scope === "station" ? t("outN", { n: n }) : "";
    if (scope === "transit") {
      var to = transitTarget(Array.from(ui.sel));
      label = to ? t("sendN", { n: n, city: to }) : "Pick parcels for one city";
    }
    q("actionGo").textContent = label; q("actionInfo").textContent = n + " selected";
    q("actionGo").disabled = busy || flushing || !authorized || (scope === "transit" && !transitTarget(Array.from(ui.sel)));
    bar.classList.remove("hidden"); document.body.classList.add("has-bar");
  }
  /* 11 Dec 2026: every pickup city sends other cities' parcels to the Lahore
     hub first. next_stop (from the server) is where this parcel goes now. */
  function nextStop(p) { return p.status === "Ready for return" ? p.origin : (p.next_stop || p.city); }
  function transitRoute(awbs) {
    var tos = new Set(), froms = new Set(), kinds = new Set();
    awbs.forEach(function (a) { var p = data.parcels.find(function (x) { return x.awb === a; }); if (p) { var ret = p.status === "Ready for return";
      tos.add(nextStop(p)); froms.add(ret ? p.city : ((p.meta && p.meta.atHub) || p.origin)); kinds.add(ret); } });
    return tos.size === 1 && froms.size === 1 && kinds.size === 1 ? { to: Array.from(tos)[0], from: Array.from(froms)[0], ret: Array.from(kinds)[0] } : null;
  }
  function transitTarget(awbs) { var r = transitRoute(awbs); return r ? r.to : ""; }
  /* A parcel still heading to (or waiting at) a hub that is not this rider's
     city: he sees it coming, but cannot receive it yet (the server refuses). */
  function hubWait(p) {
    var m = p.meta || {}, hub = String(m.atHub || m.hub || "").toLowerCase();
    if (!hub || p.status !== "Parcel now in transit") return false;
    return ((data.rider && data.rider.cities) || []).map(function (c) { return String(c).toLowerCase(); }).indexOf(hub) < 0;
  }
  /* 11 Dec 2026: a joined or emptied bilty keeps its number (no holes), so say where its parcels went */
  function biltyState(b) {
    if (b.status === "Sent") return LANG === "ur" ? "Raste mein" : "On the way";
    if (b.status === "Joined") return (LANG === "ur" ? "Bilty #" + b.joined_into + " mein jud gayi" : "Joined into bilty #" + b.joined_into);
    if (b.status === "Emptied") return LANG === "ur" ? "Khali, parcel doosri bilty mein" : "Empty, parcels moved";
    if (b.status === "Partly received") return LANG === "ur" ? "Kuch pohanch gaye" : "Partly arrived";
    if (b.status === "Received") return LANG === "ur" ? "Poori pohanch gayi" : "All arrived";
    return b.status;
  }
  function biltyName(b) { return b.bilty_no ? t("biltyNo", { n: b.bilty_no }) : b.code; }
  function openBilties(from, to, ret) {
    var cut = Date.now() - 3 * 864e5, lc = function (x) { return String(x || "").toLowerCase(); };
    return (data.batches || []).filter(function (b) {
      return b.bilty_no && lc(b.from_city) === lc(from) && lc(b.to_city) === lc(to) && (b.kind === "return") === !!ret && b.status === "Sent" &&
        !(b.received || []).length && new Date(b.sent_at).getTime() > cut;
    }).sort(function (x, y) { return Number(y.bilty_no) - Number(x.bilty_no); });
  }
  /* Cards on the screen the rider is looking at: not the other tab's panel. */
  function shownCards() {
    return Array.from(document.querySelectorAll(".view:not(.hidden) [data-search]")).filter(function (c) { return !c.hidden && !c.closest(".hidden"); });
  }
  /* Other ways riders type a city (19 Oct 2026): common spellings, joined-up
     forms and the Urdu names, so "harrapa", "yousufwala" or "ملتان" find it. */
  var CITY_WORDS = {
    "Karachi": "khi کراچی", "Lahore": "lhr لاہور", "Islamabad": "isb اسلام آباد", "Rawalpindi": "pindi rwp راولپنڈی",
    "Faisalabad": "faisal abad lyallpur fsd فیصل آباد", "Multan": "mltn ملتان", "Sahiwal": "sahiwaal ساہیوال", "Okara": "okarra اوکاڑہ",
    "Chichawatni": "chicha watni chichawatney چیچہ وطنی", "Harappa": "harrapa harapa harrappa ہڑپہ",
    "Yousuf Wala": "yousufwala yousaf wala yousafwala yusuf wala yusufwala یوسف والا", "Adda Gamber": "gamber gambar adda gambar اڈا گمبر"
  };
  function applySearch() {
    var raw = q("riderSearch").value.trim().toLowerCase(), digits = raw.replace(/\D/g, "");
    document.querySelectorAll(".view:not(.hidden) .list").forEach(function (el) {
      var cards = el.querySelectorAll("[data-search]"), visible = 0;
      cards.forEach(function (c) {
        var awb = String(c.dataset.awb || "").toLowerCase();
        var show = !raw || c.dataset.search.includes(raw) || (raw.indexOf(" ") > -1 || /wala|watni/.test(raw) ? c.dataset.search.replace(/\s+/g, "").includes(raw.replace(/\s+/g, "")) : false) || (digits.length >= 3 && awb.replace(/\D/g, "").endsWith(digits));
        c.hidden = !show; if (show) visible++;
      });
      var prev = el.querySelector(".search-empty"); if (prev) prev.remove();
      if (cards.length && !visible) { var n = document.createElement("p"); n.className = "empty search-empty"; n.textContent = "No matching parcels."; el.appendChild(n); }
    });
    /* Searching looks in every My parcels tab at once; only tabs with a match show. */
    var vp = q("view-parcels");
    if (vp) {
      vp.classList.toggle("searching", !!raw);
      vp.querySelectorAll("[data-psec]").forEach(function (sec) { sec.classList.toggle("hit", !!raw && !!sec.querySelector("[data-search]:not([hidden])")); });
    }
  }

  /* ---- load -------------------------------------------------------------- */
  async function identity() {
    var s = await sb.auth.getSession(); if (s.error) throw s.error;
    if (!s.data.session || s.data.session.user.id !== userId) throw new Error("Rider session changed. Sign in again before sending updates.");
  }
  async function load(silent) {
    if (loading || busy || flushing || !authorized) return;
    loading = true; controls();
    try {
      await identity();
      /* The three answers are fetched together (14 Oct 2026). One after the
         other they took about 2 s on office wifi, longer on a phone. */
      var got = await Promise.all([sb.from("profiles").select("role,status,rider_id").eq("id", userId).single(), sb.rpc("rider_station_view"), sb.rpc("rider_cash_summary")]);
      var pr = got[0], v = got[1], cash = got[2];
      if (pr.error) throw pr.error;
      if (!pr.data || String(pr.data.role).toLowerCase() !== "rider" || String(pr.data.status).toLowerCase() !== "active" || pr.data.rider_id !== riderId) { authorized = false; throw new Error("Rider access changed. Sign in again or contact the office."); }
      if (v.error) throw v.error;
      await identity();
      var view = v.data || {};
      data = { rider: view.rider || { name: "Rider", cities: [] }, parcels: (view.parcels || []).map(function (p) {
          var m = R.mapParcel(p); m.bucket = p.bucket; m.origin = p.origin || "Karachi"; m.attempts = Number(p.attempts || 0);
          m.shipper = p.shipper || null; m.exception = p.exception || ""; m.customerReply = p.customer_reply || null; m.rider_id = p.rider_id; m.client_id = p.client_id; m.heldBy = p.held_by || ""; m.next_stop = p.next_stop || ""; return m;
        }), batches: view.batches || [], cash: cash.error ? null : cash.data, route: view.route || null, stamp: view.stamp || "" };
      connected = true; lastSync = lastFull = Date.now();
      try { store.setItem(cacheKey, JSON.stringify({ user: userId, rider: riderId, at: lastSync, data: data })); }
      catch (_) { msg("This phone cannot save the station for offline use. Do not reload without signal.", "error"); }
      /* 28 Nov 2026 audit (CLS 0.82): the gate dropped first and the first
         render then pushed the page 68 px down in view. Draw, then reveal;
         rider.css keeps main hidden while the gate is up. */
      render(); q("gate").classList.add("hidden"); loadToday(); loadOoa();
      if (!(data.rider.cities || []).length) msg("No city is set on your rider account. Ask the office to set it.", "error");
      else if (cash.error) msg("Cash services are unavailable. Handover is disabled; contact the office.", "error");
      else if (!silent) msg("Station refreshed.", "ok");
    } catch (e) {
      connected = false;
      if (!authorized) { q("gate").classList.remove("hidden"); failGate(String(e.message || e)); }
      else if (!data.rider) failGate(String(e.message || e));
      else msg("Refresh failed. Showing your last saved station: " + String(e.message || e), "error");
    } finally { loading = false; controls(); if (connected) void flush(); }
  }

  /* ---- save + send ------------------------------------------------------- */
  async function save(job, id) {
    await lock(function () {
      var pending = jobs();
      if (pending.some(function (j) {
        if (j.kind !== job.kind || j.state === "review") return false;
        if (job.kind === "swap") return j.awb === job.awb;
        if (job.kind === "station") return j.action === job.action && JSON.stringify(j.list) === JSON.stringify(job.list);
        if (job.kind === "expense") return j.amount === job.amount && j.category === job.category && j.note === job.note && (Date.now() - Date.parse(j.at || 0)) < 15000;
        if (job.kind === "deposit") return true;
        return job.kind !== "status" || j.to === job.to && JSON.stringify(j.list) === JSON.stringify(job.list);
      })) throw new Error("This action is already saved. Reconnect or ask the office to review it; do not submit it twice.");
      queue.add(Object.assign(job, { key: key(job.kind), at: new Date().toISOString(), state: "pending" }));
    });
    render(); msg(SAVED_MSG, "info", id);
    ping(navigator.onLine ? "Saved — sending to NovaX…" : "Saved on this phone. It will send when you are back online.", "info", 30);
  }
  /* "Awaiting server confirmation" is true only until NovaX answers. It used
     to stay on screen after the green "✓ collected", so a rider could not
     tell whether the action had gone through. */
  var SAVED_MSG = "Saved on this phone. Awaiting server confirmation.";
  function clearSaved() { ["notice", "expenseResult", "cashResult"].forEach(function (id) { var el = q(id); if (el && el.textContent === SAVED_MSG) { el.className = "notice"; el.textContent = ""; } }); }
  var DONE_VERB = { collect: "Collect", receive: "Receive", out: "Take out", delivered: "Delivered", reattempt: "Reattempt", refused: "Refused", not_available: "Not available", transit: "Send batch", Delivered: "Delivered" };
  var DONE_WORDS = { collect: "collected", receive: "received", out: "out for delivery", delivered: "delivered", reattempt: "set for reattempt", refused: "marked refused", not_available: "marked not available", transit: "sent" };
  /* 21 Oct 2026: a rider action NovaX refuses is written to the office's
     error log (portal_error_logs, source "rider") with the rider's email, so
     "I could not take it out" can be looked up instead of guessed. */
  function logReject(rpc, text) {
    if (DEMO || !sb) return;
    try { Promise.resolve(sb.rpc("log_portal_error", { p_source: "rider", p_rpc_name: rpc, p_page: "rider.html · " + (data.rider && data.rider.name || ""), p_message: String(text).slice(0, 480), p_severity: "warning" })).catch(function () {}); } catch (_) {}
  }
  async function flush() {
    if (flushing || loading || busy || !authorized || !navigator.onLine || !jobs().some(function (j) { return j.state !== "review"; })) { void voiceFlush(); return; }
    flushing = true; controls(); var changed = false, rejected = false;
    try {
      await lock(async function () {
        var pending = jobs().filter(function (j) { return j.state !== "review"; });
        if (pending.length) lastAttempt = Date.now();
        for (var j of pending) {
          if (!authorized || !navigator.onLine) break;
          await identity();
          var name, args;
          if (j.kind === "station") { name = "rider_station_action"; args = { p_awbs: j.list, p_action: j.action, p_reason: j.reason || "", p_key: j.key, p_loc: j.location || null, p_extra: j.extra || {} }; }
          else if (j.kind === "swap") { name = "rider_swap_complete"; args = { p_out_awb: j.awb, p_outcome: j.outcome, p_reason: j.reason || "", p_key: j.key, p_loc: j.location || null }; }
          else if (j.kind === "status") { name = "rider_batch_update_status"; args = { p_awbs: j.list, p_to: j.to, p_reason: j.reason || "", p_batch_key: j.key, p_delivery_loc: j.location || null }; }
          else if (j.kind === "expense") { name = "rider_add_expense"; args = { p_key: j.key, p_category: j.category, p_amount: j.amount, p_note: j.note }; }
          else if (j.kind === "deposit") { name = "rider_deposit_cash_v2"; args = { p_batch_key: j.key, p_expected_gross: j.gross, p_expected_expenses: j.expenses, p_expected_net: j.net, p_method: j.method, p_reference: j.reference || "" }; }
          else throw new Error("Unknown saved action. Contact the office.");
          var response;
          try { response = await sb.rpc(name, args); } catch (e) { response = { error: e }; }
          if (response.error) {
            /* A rejection is an ANSWER from the server: the connection is fine.
               Only a network-type failure means we are offline. Marking a
               rejection as "not connected" disabled the cash handover over an
               unrelated parcel dispute (audit RIDER-018). */
            if (R.retryable(response.error)) {
              connected = false;
              try { queue.change(j.key, { lastError: String(response.error.message || response.error).slice(0, 120), lastTry: new Date().toISOString() }); } catch (_) {}
              msg("Connection interrupted. The same saved reference will retry; do not repeat the action.", "info");
              retryDelay = Math.min(60000, retryDelay ? retryDelay * 2 : 5000);
              clearTimeout(retryTimer); retryTimer = setTimeout(function () { void flush(); }, retryDelay);
              break;
            }
            /* With two riders on one station the usual refusal is "the other
               rider already has it". Fetch the station again so the parcel
               leaves this screen now, not at the next minute's refresh. */
            rejected = true;
            queue.change(j.key, { state: "review", error: String(response.error.message || response.error) });
            logReject(name, (j.action || j.to || j.kind) + " " + (j.list || (j.awb ? [j.awb] : [])).slice(0, 20).join(",") + ": " + String(response.error.message || response.error));
            msg("Action rejected. Its reference is kept for office review: " + String(response.error.message || response.error), "error");
            ping("Not accepted: " + String(response.error.message || response.error).slice(0, 140), "error", [120]); break;
          }
          if (!response.data || (j.kind === "station" || j.kind === "status") && !Array.isArray(response.data.moved)) { queue.change(j.key, { state: "review", error: "Unexpected server acknowledgement; office must check this reference." }); break; }
          if (j.kind === "station") {
            var sent = (j.list || []).map(function (a) { return String(a).toUpperCase(); }).sort().join(","),
                got = response.data.moved.map(function (a) { return String(a).toUpperCase(); }).sort().join(",");
            if (sent !== got) { queue.change(j.key, { state: "review", error: "NovaX confirmed " + response.data.moved.length + " of " + (j.list || []).length + " parcels; office must check this reference." }); break; }
          }
          await identity(); queue.remove(j.key); connected = true; changed = true; retryDelay = 0;
          /* 11 Dec 2026: the bilty number stays on screen so the rider can write it on the sack */
          if (j.kind === "station" && j.action === "transit" && response.data.bilty_no) msg("✓ " + t("biltySent", { n: response.data.bilty_no, k: response.data.count, city: (j.extra && j.extra.to_city) || "" }), "ok");
          if (j.kind === "station") ping("✓ " + response.data.count + " parcel" + (response.data.count === 1 ? "" : "s") + " " + (DONE_WORDS[j.action] || "saved") + (response.data.bilty_no ? " · bilty #" + response.data.bilty_no : response.data.batch ? " · batch " + response.data.batch : ""), "ok", [40, 60, 40]);
          else if (j.kind === "swap") ping(j.outcome === "exchanged" ? "✓ Exchange done — new item delivered, old item collected (" + (response.data.back_awb || "") + ")" : "✓ Recorded: exchange did not happen. Bring the new item back.", "ok", [40, 60, 40]);
          else if (j.kind === "expense") ping("✓ Expense recorded", "ok", [40, 60, 40]);
          if (j.kind === "deposit") msg(LANG === "ur" ? money(response.data.net) + " jama ho gaye (" + (j.method || "") + "). Office tasdeeq karega. Ref " + j.key : money(response.data.net) + " handover recorded (" + (j.method || "") + "). Awaiting office confirmation. Ref " + j.key, "ok", "cashResult");
        }
      });
    } catch (e) { connected = false; msg(String(e.message || e), "error"); }
    finally { flushing = false; if (changed && !jobs().some(function (j) { return j.state !== "review"; })) clearSaved(); render(); if (changed || rejected) void load(true); void voiceFlush(); }
  }

  /* ---- dialogs ----------------------------------------------------------- */
  function confirm(title, text, reasons, extra) {
    return new Promise(function (resolve) {
      var dialog = q("actionDialog"), input = q("reasonOther"), ex = q("extraInput");
      q("dialogTitle").textContent = title; q("dialogText").textContent = text; q("dialogError").textContent = ""; input.value = ""; ex.value = extra && extra.value || "";
      q("reasonLabel").classList.toggle("hidden", !reasons);
      q("extraLabel").classList.toggle("hidden", !extra);
      ex.type = extra && extra.type || "text"; ex.min = extra && extra.min_value || ""; ex.max = extra && extra.max_value || "";
      if (extra) { q("extraLabelText").textContent = extra.label; ex.placeholder = extra.placeholder || ""; }
      q("reasonPresets").innerHTML = (reasons || []).map(function (r) { return '<button class="btn secondary" type="button" data-reason="' + esc(r) + '">' + esc(r) + '</button>'; }).join("");
      q("reasonPresets").onclick = function (e) { var b = e.target.closest("[data-reason]"); if (b) input.value = b.dataset.reason; };
      dialog.querySelector("form").onsubmit = function (e) {
        if (e.submitter && e.submitter.value === "confirm") {
          if (reasons && !input.value.trim()) { e.preventDefault(); q("dialogError").textContent = "Choose or enter a reason."; return; }
          if (extra && extra.required && ex.value.trim().length < (extra.min || 1)) { e.preventDefault(); q("dialogError").textContent = extra.error || "Fill this in."; return; }
        }
      };
      dialog.returnValue = "cancel";
      dialog.onclose = function () {
        var ok = dialog.returnValue === "confirm";
        resolve(!ok ? null : (extra ? { reason: input.value.trim(), extra: ex.value.trim() } : (input.value.trim() || true)));
        dialog.onclose = null;
      };
      dialog.showModal();
    });
  }
  /* Before parcels are marked received: every one listed, ticked, grouped by
     batch, so the rider checks them against what is in his hands and unticks
     what did not come. Resolves with the ticked tracking numbers, or null. */
  function checkParcels(list, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var dialog = q("actionDialog"), box = q("reasonPresets"), go = q("dialogConfirm"), was = go.textContent, groups = {}, order = [];
      list.forEach(function (a) {
        var p = data.parcels.filter(function (x) { return x.awb === a; })[0] || { awb: a, consignee: "", meta: {} };
        /* the batch that lists it (what the screen shows), else the code on the parcel */
        var bt = (data.batches || []).filter(function (b) { return (b.awbs || []).indexOf(a) > -1; })[0];
        var g = bt ? biltyName(bt) : p.meta && p.meta.biltyNo ? t("biltyNo", { n: p.meta.biltyNo }) : p.meta && p.meta.transitBatch ? p.meta.transitBatch : isReturn(p) ? t("returnsGroup") : t("noBatch");
        if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(p);
      });
      q("dialogTitle").textContent = list.length === 1 ? t("checkTitle1") : t("checkTitle", { n: list.length });
      q("dialogText").textContent = opts.unticked ? t("looseText") : t("checkText");
      q("dialogError").textContent = ""; q("reasonLabel").classList.add("hidden"); q("extraLabel").classList.add("hidden");
      box.classList.add("check"); box.onclick = null;
      box.innerHTML = '<p class="check-count" id="checkCount"></p>' + order.map(function (g) {
        return '<h3 class="grp">' + esc(g) + ' (' + groups[g].length + ')</h3>' + groups[g].map(function (p) {
          return '<label class="check-row"><input type="checkbox" data-keep="' + esc(p.awb) + '"' + (opts.unticked ? "" : " checked") + '>' + awbHtml(p.awb) +
            '<span class="who">' + esc(p.consignee || "") + (p.city ? '<small>' + esc((p.origin || "") + " → " + p.city) + '</small>' : '') + '</span></label>';
        }).join("");
      }).join("");
      function count() {
        var k = box.querySelectorAll("[data-keep]:checked").length;
        q("checkCount").textContent = t("checkCount", { k: k, n: list.length });
        go.textContent = t("receiveN", { n: k }); go.disabled = !k;
      }
      box.onchange = count; count();
      dialog.querySelector("form").onsubmit = null;
      dialog.returnValue = "cancel";
      dialog.onclose = function () {
        var keep = dialog.returnValue === "confirm" ? Array.from(box.querySelectorAll("[data-keep]:checked")).map(function (x) { return x.dataset.keep; }) : null;
        go.textContent = was; go.disabled = false; box.classList.remove("check"); box.onchange = null; box.innerHTML = "";
        dialog.onclose = null; resolve(keep && keep.length ? keep : null);
      };
      dialog.showModal();
    });
  }
  /* ---- voice notes (18 Oct 2026) -------------------------------------------
     After Refused or Not available the rider records up to 60 seconds for the
     shipper, who plays it in the portal. The status saves first, exactly as
     before; the recording waits on this phone (IndexedDB, survives a closed
     app) and uploads only after NovaX has confirmed that status, because the
     storage rule checks it. Database side: sql_novax_rider_voice_notes_20261018.sql.
     The only way past the recorder without a note is a blocked microphone,
     which is recorded (rider_voice_skip) and shows on the office report. */
  var VOICE = { db: null, mem: {}, pending: {}, flushing: false, timer: null, MAX: 60000, MIN: 3000, BYTES: 1048576 };
  /* Piloted with Khalid, then switched on for every rider on 18 Oct 2026
     ("*"). Remove "*" to go back to only the listed riders. The demo always
     has it. Waiting notes still send for anyone. */
  var VOICE_RIDERS = ["*", "234b3d41-47ef-46bd-b427-d27f0ea9fd53"];   // every rider (18 Oct 2026); Khalid, Lahore piloted it
  function voiceOn() { return DEMO || VOICE_RIDERS.indexOf("*") > -1 || VOICE_RIDERS.indexOf(String(riderId || "")) > -1; }
  function voiceDb() {
    if (VOICE.db) return VOICE.db;
    VOICE.db = new Promise(function (resolve) {
      try {
        var req = indexedDB.open("novaxRiderVoice", 1);
        req.onupgradeneeded = function () { req.result.createObjectStore("notes", { keyPath: "key" }); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
        /* 21 Oct 2026: on some riders' phones storage never answered, and the
           "microphone blocked" button waited on it forever. Memory instead. */
        setTimeout(function () { resolve(null); }, 2500);
      } catch (_) { resolve(null); }
    });
    return VOICE.db;
  }
  /* Falls back to memory when IndexedDB is unavailable (private window): the
     note still sends, but only while the app stays open. */
  /* 18 Oct 2026: iPhone Safari refused to store the recording (a Blob) and
     failed with an empty error, which the recorder showed as "null" and
     which left the rider stuck on it. The note is now stored as plain bytes,
     every failure has a readable message, and when the phone cannot store it
     at all the note is kept in memory and still sends while the app is open:
     storage trouble never blocks a rider. */
  function voiceTx(mode, fn) {
    return voiceDb().then(function (db) {
      if (!db) return fn(null);
      return new Promise(function (resolve, reject) {
        var tx, out;
        try { tx = db.transaction("notes", mode); out = fn(tx.objectStore("notes")); }
        catch (e) { reject(e || new Error("This phone could not open its storage.")); return; }
        tx.oncomplete = function () { resolve(out && out.result !== undefined ? out.result : out); };
        tx.onerror = function () { reject(tx.error || new Error("This phone could not save the voice note.")); };
        tx.onabort = function () { reject(tx.error || new Error("This phone could not save the voice note.")); };
        setTimeout(function () { reject(new Error("This phone's storage did not answer.")); }, 4000);
      });
    });
  }
  function voiceAll() {
    var mem = Object.keys(VOICE.mem).map(function (k) { return VOICE.mem[k]; });
    return voiceTx("readonly", function (st) { return st ? st.getAll() : null; }).catch(function () { return null; }).then(function (rows) {
      var byKey = {};
      (rows || []).concat(mem).forEach(function (x) { if (x && x.key) byKey[x.key] = x; });
      return Object.keys(byKey).map(function (k) { return byKey[k]; }).filter(function (x) { return x.user === userId && x.rider === riderId; });
    });
  }
  function voicePut(row) {
    VOICE.mem[row.key] = row;
    return voiceTx("readwrite", function (st) { if (st) st.put(row); }).then(function () { if (row.state !== "review") VOICE.memOnly = false; })
      .catch(function () { VOICE.memOnly = true; });   /* kept in memory; sends while the app is open */
  }
  function voiceDel(k) { delete VOICE.mem[k]; return voiceTx("readwrite", function (st) { if (st) st["delete"](k); }).catch(function () {}); }
  function voiceBlob(r) { return r.blob instanceof Blob ? r.blob : new Blob([r.buf || new ArrayBuffer(0)], { type: r.mime }); }
  function voiceRefresh() {
    return voiceAll().then(function (rows) {
      var m = {}; rows.forEach(function (r) { m[r.awb] = r.state === "review" ? "review" : (m[r.awb] || "pending"); });
      VOICE.pending = m; VOICE.rows = rows;
    }).catch(function () {});
  }
  function voiceMime() {
    if (!window.MediaRecorder) return null;
    var c = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    for (var i = 0; i < c.length; i++) { try { if (MediaRecorder.isTypeSupported(c[i])) return c[i]; } catch (_) {} }
    return "";
  }
  function voiceKind(m) {
    m = String(m || "").split(";")[0].trim();
    return { "audio/webm": ["audio/webm", "webm"], "audio/mp4": ["audio/mp4", "m4a"], "audio/ogg": ["audio/ogg", "ogg"],
             "audio/aac": ["audio/aac", "aac"], "audio/mpeg": ["audio/mpeg", "mp3"] }[m] || ["audio/webm", "webm"];
  }
  function voiceClock(ms) { var x = Math.max(0, Math.round(ms / 1000)); return Math.floor(x / 60) + ":" + String(x % 60).padStart(2, "0"); }
  /* Resolves when the rider has sent a note or recorded why there is none. */
  function voiceCapture(p, action, reason, location) {
    return new Promise(function (resolve) {
      var dialog = q("voiceDialog"), rec = q("voiceRec"), recText = q("voiceRecText"), bar = q("voiceBar"), time = q("voiceTime");
      var stage = q("voiceStage"), review = q("voiceReview"), blocked = q("voiceBlocked"), err = q("voiceError"), play = q("voicePlay");
      var stream = null, mr = null, chunks = [], startedAt = 0, recordedAt = "", tick = null, blob = null, dur = 0, url = "", mime = "";
      var status = action === "refused" ? t("refused") : t("notAvailable");
      q("voiceFor").innerHTML = "<b>" + esc(p.awb) + "</b> · " + esc(status) + (reason ? " · " + esc(reason) : "");
      function show(which) { stage.classList.toggle("hidden", which !== "stage"); review.classList.toggle("hidden", which !== "review"); blocked.classList.toggle("hidden", which !== "blocked"); }
      function idle() { rec.classList.remove("on"); recText.textContent = t("voiceTapStart"); bar.style.width = "0"; time.textContent = "0:00 / 1:00"; }
      function stopTracks() { try { if (stream) stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (_) {} stream = null; }
      function reset() { err.textContent = ""; if (url) { URL.revokeObjectURL(url); url = ""; } play.removeAttribute("src"); blob = null; dur = 0; idle(); show("stage"); }
      function fail(why, text) { stopTracks(); clearInterval(tick); idle(); q("voiceBlockedText").textContent = text; blocked.dataset.why = why; show("blocked"); }
      function finish(row) {
        clearInterval(tick); stopTracks(); if (url) URL.revokeObjectURL(url);
        dialog.removeEventListener("cancel", noCancel); dialog.close(); resolve(row);
      }
      function noCancel(e) { e.preventDefault(); if (!(mr && mr.state === "recording")) q("voiceLater").click(); }
      async function start() {
        err.textContent = "";
        mime = voiceMime();
        if (mime === null || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { fail("mic_error", t("voiceNoMic")); return; }
        /* Some phones and in-app browsers never answer the microphone request:
           after 10 s the rider gets the "microphone blocked" exit. */
        try { stream = await Promise.race([navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }),
          new Promise(function (_, no) { setTimeout(function () { no(Object.assign(new Error("No answer"), { name: "TimeoutError" })); }, 10000); })]); }
        catch (e) { fail(e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "no_mic" : "mic_error", e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? t("voiceBlocked") : t("voiceNoMic")); return; }
        try { mr = new MediaRecorder(stream, Object.assign({ audioBitsPerSecond: 24000 }, mime ? { mimeType: mime } : {})); }
        catch (_) { try { mr = new MediaRecorder(stream); } catch (e2) { fail("mic_error", t("voiceNoMic")); return; } }
        chunks = [];
        mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        mr.onstop = function () {
          clearInterval(tick); stopTracks(); rec.classList.remove("on");
          dur = Math.min(VOICE.MAX, Date.now() - startedAt);
          blob = new Blob(chunks, { type: mr.mimeType || mime || "audio/webm" });
          if (dur < VOICE.MIN) { idle(); err.textContent = t("voiceShort"); blob = null; return; }
          if (blob.size > VOICE.BYTES) { idle(); err.textContent = t("voiceBig"); blob = null; return; }
          /* A phone that records but hands back (almost) nothing, e.g. after a
             call interrupted it: offer another try or the microphone exit now,
             rather than a note NovaX would refuse later. */
          if (blob.size < 800) { blob = null; fail("mic_error", t("voiceNoMic")); return; }
          url = URL.createObjectURL(blob); play.src = url; time.textContent = voiceClock(dur);
          q("voiceLen").textContent = t("voiceRecorded", { len: voiceClock(dur) }); show("review");
        };
        mr.start(1000); startedAt = Date.now(); recordedAt = new Date().toISOString();
        rec.classList.add("on"); recText.textContent = t("voiceTapStop");
        tick = setInterval(function () {
          var e = Date.now() - startedAt; bar.style.width = Math.min(100, e / VOICE.MAX * 100) + "%"; time.textContent = voiceClock(e) + " / 1:00";
          if (e >= VOICE.MAX && mr && mr.state === "recording") mr.stop();
        }, 200);
        try { if (navigator.vibrate) navigator.vibrate(30); } catch (_) {}
      }
      rec.onclick = function () { if (mr && mr.state === "recording") mr.stop(); else void start(); };
      q("voiceAgain").onclick = reset;
      /* 28 Nov 2026: never trap the rider. The status is already saved; the
         note can be recorded later from "What you marked today". */
      q("voiceLater").onclick = function () { if (mr && mr.state === "recording") { try { mr.onstop = null; mr.stop(); } catch (_) {} } finish(null); };
      q("voiceRetryMic").onclick = function () { reset(); void start(); };
      q("voiceSend").onclick = async function () {
        if (!blob) return;
        var kind = voiceKind(blob.type), cid = p.client_id || p.clientId || "";
        var rand = Array.from(crypto.getRandomValues(new Uint8Array(4))).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
        var buf; try { buf = await blob.arrayBuffer(); } catch (e) { buf = null; }
        var row = { key: "voice-" + riderId + "-" + crypto.randomUUID(), type: "note", user: userId, rider: riderId, awb: p.awb.toUpperCase(), action: action,
          path: cid + "/" + p.awb.toUpperCase() + "/" + riderId + "-" + Date.now() + "-" + rand + "." + kind[1], mime: kind[0], bytes: blob.size, duration_ms: Math.round(dur),
          reason: reason || "", lat: location && location.lat || null, lng: location && location.lng || null, accuracy: location && location.accuracy || null,
          recorded_at: recordedAt, buf: buf, blob: buf ? null : blob, state: "pending", at: new Date().toISOString() };
        /* 21 Oct 2026: the dialog closes now; saving to the phone and sending
           follow behind it, so storage can never hold a rider here. */
        VOICE.mem[row.key] = row; finish(row);
        voicePut(row).then(function () { ping(VOICE.memOnly ? "Voice note saved. Keep the app open until it sends." : t("voiceSaved"), "info", 30); void voiceFlush(); });
      };
      q("voiceSkip").onclick = async function () {
        var row = { key: "voice-" + riderId + "-" + crypto.randomUUID(), type: "skip", why: blocked.dataset.why === "no_mic" ? "no_mic" : "mic_error",
          user: userId, rider: riderId, awb: p.awb.toUpperCase(), action: action, state: "pending", at: new Date().toISOString() };
        VOICE.mem[row.key] = row; finish(row);
        voicePut(row).then(function () { void voiceFlush(); });
      };
      dialog.addEventListener("cancel", noCancel);
      reset(); dialog.showModal();
    }).then(function (row) { return voiceRefresh().then(function () { render(); return row; }); });
  }
  /* A send that never answers would keep every later note waiting: after
     45 s it counts as a network failure and is tried again. */
  function voiceLimit(pr) {
    return Promise.race([Promise.resolve(pr), new Promise(function (ok) { setTimeout(function () { ok({ error: { message: "network timeout" } }); }, 45000); })]);
  }
  /* Sends waiting notes once their parcel's status has reached NovaX. */
  async function voiceFlush() {
    if (VOICE.flushing || flushing || !authorized || !navigator.onLine || !sb) return;
    VOICE.flushing = true;
    try {
      var rows = (await voiceAll()).filter(function (r) { return r.state !== "review"; }), waiting = pendingAwbs();
      for (var r of rows) {
        if (waiting.has(r.awb)) continue;   /* its Refused / not available is still on the phone */
        var res;
        if (r.type === "skip") {
          try { res = await voiceLimit(sb.rpc("rider_voice_skip", { p_awb: r.awb, p_why: r.why })); } catch (e) { res = { error: e }; }
        } else {
          var up;
          try { up = await voiceLimit(sb.storage.from("parcel-voice").upload(r.path, voiceBlob(r), { contentType: r.mime, upsert: false, cacheControl: "3600" })); } catch (e) { up = { error: e }; }
          /* Already there from an earlier try that lost its answer: attach it. */
          if (up && up.error && !/exist|duplicate|409/i.test(String(up.error.message || up.error.statusCode || up.error))) res = up;
          else {
            try {
              res = await voiceLimit(sb.rpc("rider_voice_attach", { p_awb: r.awb, p_path: r.path, p_duration_ms: r.duration_ms, p_mime: r.mime, p_bytes: r.bytes,
                p_reason: r.reason || null, p_lat: r.lat, p_lng: r.lng, p_accuracy: r.accuracy, p_recorded_at: r.recorded_at }));
            } catch (e) { res = { error: e }; }
          }
        }
        if (res && res.error) {
          if (R.retryable(res.error) || /fetch|network/i.test(String(res.error.message || res.error))) {
            clearTimeout(VOICE.timer); VOICE.timer = setTimeout(function () { void voiceFlush(); }, 30000); break;
          }
          await voicePut(Object.assign({}, r, { state: "review", error: String(res.error.message || res.error) }));
          logReject(r.type === "skip" ? "rider_voice_skip" : "rider_voice_attach", r.awb + ": " + String(res.error.message || res.error));
          continue;
        }
        await voiceDel(r.key);
        if (r.type === "note") ping("🎙 " + t("voiceSent") + " · " + r.awb, "ok", [30]);
      }
    } catch (e) { /* the next refresh tries again */ }
    finally { VOICE.flushing = false; await voiceRefresh(); paintVoiceQueue(); render(); }
  }
  /* Notes NovaX would not accept stay on the phone until the rider retries or
     removes them, beside the other saved actions. */
  function paintVoiceQueue() {
    var host = q("voiceReview2");
    if (!host) { host = document.createElement("div"); host.id = "voiceReview2"; host.className = "list"; var qr = q("queueReview"); if (!qr) return; qr.insertAdjacentElement("afterend", host); }
    var bad = (VOICE.rows || []).filter(function (r) { return r.state === "review"; });
    host.innerHTML = bad.map(function (r) {
      return '<article class="parcel"><b>Voice note not accepted: ' + esc(r.awb) + '</b><p>' + esc(r.error || "") + '</p><div class="actions"><button class="btn secondary" type="button" data-vretry="' + esc(r.key) + '">Retry</button><button class="btn danger" type="button" data-vdrop="' + esc(r.key) + '">Remove from phone</button></div></article>';
    }).join("");
    host.onclick = async function (e) {
      var a = e.target.closest("[data-vretry]"), b = e.target.closest("[data-vdrop]");
      var k = a ? a.dataset.vretry : b ? b.dataset.vdrop : ""; if (!k) return;
      var row = (VOICE.rows || []).find(function (x) { return x.key === k; }); if (!row) return;
      if (a) { await voicePut(Object.assign({}, row, { state: "pending", error: "" })); void voiceFlush(); }
      else if (window.confirm("Remove this voice note from the phone? The shipper will not hear it.")) { await voiceDel(k); await voiceRefresh(); paintVoiceQueue(); render(); }
    };
  }

  /* ---- GPS (14 Oct 2026) --------------------------------------------------
     A phone needs time to find itself: asked at the moment of "Delivered",
     the reading came after up to 10 s of waiting, often weak, and the rider
     stood there watching "Getting GPS fix". Now the phone follows the rider
     while he has parcels out (or is on Pickup with shippers to visit) and the
     app is open, so a sharp reading is usually ready the moment he taps.
     Every action that happens at a door (delivered, refused, not available,
     reattempt, exchange, collected) and taking parcels out at the station
     saves where he was; the office sees the stops and the km between them. */
  var geo = { watch: null, fix: null, fixAt: 0, denied: false, ok: false, declined: false, asking: null };
  /* 29 Nov 2026: say what location is for BEFORE anything reads it (Play User
     Data policy). The phone's own permission box only follows "Continue". */
  var GEO_OK = "nvRiderGeoOk";
  function geoConsented() { if (geo.ok) return true; try { return localStorage.getItem(GEO_OK) === "1"; } catch (_) { return false; } }
  function geoAsk() {
    if (geoConsented()) return Promise.resolve(true);
    if (geo.declined) return Promise.resolve(false);
    if (geo.asking) return geo.asking;
    var d = q("geoDialog");
    if (!d || typeof d.showModal !== "function") return Promise.resolve(false);
    var ur = LANG === "ur";
    q("geoTitle").textContent = ur ? "Aap ki location" : "Your location";
    q("geoBody").textContent = ur
      ? "NovaX aap ki location is liye leta hai ke office aur seller dekh sakein ke parcel kahan collect, deliver ya refuse hua."
      : "NovaX uses your location so the office and the seller can see where a parcel was collected, delivered or refused.";
    q("geoWhen").textContent = ur
      ? "Sirf jab app khuli ho aur aap ke paas pickup ya parcel hon. Har parcel lagane par jagah save hoti hai."
      : "Only while this app is open and you have pickups or parcels. The place is saved with each parcel you mark.";
    q("geoNever").textContent = ur ? "Background mein location nahi li jati." : "It is never read in the background.";
    q("geoLater").textContent = ur ? "Abhi nahi" : "Not now";
    q("geoGo").textContent = ur ? "Aage barhein" : "Continue";
    /* Apple: only "Continue" before the system's location question. */
    var ios = !!(window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === "ios");
    q("geoLater").classList.toggle("hidden", ios);
    geo.asking = new Promise(function (resolve) {
      function done(yes) {
        q("geoGo").onclick = q("geoLater").onclick = d.oncancel = null;
        if (d.open) d.close();
        geo.asking = null;
        if (yes) { geo.ok = true; geo.declined = false; geo.denied = false; try { localStorage.setItem(GEO_OK, "1"); } catch (_) {} }
        else { geo.declined = true; geo.denied = true; }
        resolve(yes); paintGeo();
      }
      q("geoGo").onclick = function () { done(true); };
      q("geoLater").onclick = function () { done(false); };
      d.oncancel = function (e) { e.preventDefault(); if (!ios) done(false); };
      d.showModal();
    });
    return geo.asking;
  }
  function geoWanted() {
    return !DEMO && authorized && !document.hidden && !!navigator.geolocation && typeof navigator.geolocation.watchPosition === "function" &&
      /* 28 Nov 2026: was ui.view === "pickup", a screen that no longer exists
         (collecting happens on Process since 3 Nov), so GPS never warmed up
         before a pickup. Driven by the work the rider has, not the screen. */
      (inBucket("out").length > 0 || inBucket("pickup").length > 0);
  }
  function geoStop() { if (geo.watch != null) { try { navigator.geolocation.clearWatch(geo.watch); } catch (_) {} geo.watch = null; } paintGeoWhy(); }
  function geoSync() {
    if (!geoWanted()) { geoStop(); return; }
    if (geo.watch != null) return;
    if (!geoConsented()) { if (!geo.declined) geoAsk().then(function (yes) { if (yes) geoSync(); }); return; }
    try {
      geo.watch = navigator.geolocation.watchPosition(function (p) {
        if (!p || !p.coords) return; var was = geo.denied; geo.fix = p; geo.fixAt = Date.now(); geo.denied = false; if (was) paintGeo(); else paintGeoWhy();
      }, function (e) { if (e && e.code === 1) { geo.denied = true; geoStop(); paintGeo(); } }, { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
    } catch (_) { geo.watch = null; }
  }
  /* What location is used for, always in view while it is on (review 28 Nov):
     only while the app is open and parcels are out, saved with each parcel
     marked; never in the background. */
  function paintGeoWhy() {
    var el = q("geoWhy"); if (!el) return;
    var on = geo.watch != null && !geo.denied;
    el.classList.toggle("hidden", !on);
    el.textContent = LANG === "ur" ? "Location on: sirf app khuli ho aur parcel bahar hon. Har parcel lagane par jagah save hoti hai. Background mein nahi." :
      "Location on: only while this app is open and you have parcels out. Saved with each parcel you mark. Never in the background.";
  }
  function paintGeo() {
    paintGeoWhy();
    var el = q("geoNote"); if (!el) return;
    el.classList.toggle("hidden", !(geo.denied && authorized && (inBucket("out").length || inBucket("pickup").length)));
    el.textContent = geo.declined ? (LANG === "ur" ? "Location band hai. Chalu karne ke liye yahan dabayein." : "Location is off. Tap here to turn it on.") : t("geoOff");
    el.onclick = geo.declined ? function () { geo.declined = false; geo.denied = false; geoAsk().then(function (yes) { if (yes) geoSync(); }); } : null;
  }
  /* The reading saved with an action. "at" is when the rider tapped, so an
     action saved offline still lands at the right time on his route. wait:
     how long to keep looking for a reading within 30 m; 0 = use what the
     phone already has. */
  function gps(wait, tappedAt) {
    var at = tappedAt || new Date().toISOString();
    if (DEMO) return Promise.resolve({ lat: 31.5204, lng: 74.3587, accuracy: 15, at: at, fix_at: at });   /* no location prompt on a preview */
    if (!navigator.geolocation) return Promise.resolve({ unavailable: true, reason: "no_gps", at: at });
    if (!geoConsented()) return geoAsk().then(function (yes) { return yes ? gps(wait, at) : { unavailable: true, reason: "denied", at: at }; });
    var GOOD = 30, FRESH = 20000;
    function out(p, when) { return { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), at: at, fix_at: new Date(when).toISOString() }; }
    var best = geo.fix && Date.now() - geo.fixAt <= FRESH ? geo.fix : null, bestAt = geo.fixAt;
    if (best && best.coords.accuracy <= GOOD) return Promise.resolve(out(best, bestAt));
    if (!wait) return Promise.resolve(best ? out(best, bestAt) : { unavailable: true, reason: geo.denied ? "denied" : "no_fix", at: at });
    return new Promise(function (resolve) {
      var done = false, watch = null, timer = null;
      function finish(reason) {
        if (done) return; done = true; clearTimeout(timer);
        if (watch != null) { try { navigator.geolocation.clearWatch(watch); } catch (_) {} }
        resolve(best ? out(best, bestAt) : { unavailable: true, reason: reason || (geo.denied ? "denied" : "no_fix"), at: at });
      }
      function take(p) {
        if (!p || !p.coords) return;
        geo.fix = p; geo.fixAt = Date.now(); geo.denied = false;
        if (!best || p.coords.accuracy < best.coords.accuracy) { best = p; bestAt = geo.fixAt; }
        if (best.coords.accuracy <= GOOD) finish(); else msg(t("gpsWait") + " ±" + Math.round(best.coords.accuracy) + " m", "info");
      }
      function fail(e) { if (e && e.code === 1) { geo.denied = true; paintGeo(); finish("denied"); } }
      msg(t("gpsWait"), "info");
      timer = setTimeout(function () { finish(); }, wait);
      if (typeof navigator.geolocation.watchPosition !== "function") { navigator.geolocation.getCurrentPosition(function (p) { take(p); finish(); }, function (e) { fail(e); finish(); }, { enableHighAccuracy: true, timeout: wait, maximumAge: 0 }); return; }
      try { watch = navigator.geolocation.watchPosition(take, fail, { enableHighAccuracy: true, timeout: wait, maximumAge: 0 }); } catch (_) { finish(); }
    });
  }

  /* ---- actions ----------------------------------------------------------- */
  async function station(list, action, reason, extra, location) {
    await save({ kind: "station", list: list.map(function (a) { return String(a).toUpperCase(); }).sort(), action: action, reason: reason || "", extra: extra || {}, location: location || null });
  }
  /* Collecting at a shipper and taking parcels out at the station are stops
     on the route too: a short wait, never the full one. */
  var BAR_GPS = { collect: 5000, out: 5000 };
  async function runBar() {
    if (busy || flushing || !authorized) return;
    var scope = scopeNow(), list = Array.from(ui.sel);
    if (!list.length) return;
    busy = true; controls();
    try {
      var action = { collect: "collect", receive: "receive", station: "out" }[scope];
      if (action === "receive") {
        var keep = await checkParcels(list);
        if (!keep) return;   /* closed without confirming: the selection stays as it was */
        list = keep;   /* what was unticked did not arrive: it is left out, and the selection clears below */
      }
      if (action) {
        var extra = null;
        if (action === "out") {
          /* 10 Dec 2026: a Reattempt goes back out without a question. */
          if (data.parcels.some(function (p) { return list.indexOf(p.awb) > -1 && p.status === "Reattempt"; })) extra = { early: true };
        }
        var here = BAR_GPS[action] ? await gps(BAR_GPS[action]) : null;
        for (var ci = 0; ci < list.length; ci += 200) await station(list.slice(ci, ci + 200), action, "", extra, here);
      }
      else if (scope === "transit") {
        if (list.length > 200) throw new Error("A batch can hold 200 parcels. Select 200 or fewer and send the rest as a second batch.");
        await sendTransit(list);
      }
      else return;
      ui.sel.clear(); ui.selScope = "";
    } catch (e) { msg(String(e.message || e), "error"); }
    finally { busy = false; render(); void flush(); }
  }
  async function bulkAct(action, list, opts) {
    if (busy || flushing || !authorized || !list.length) return;
    busy = true; controls();
    try {
      if (action === "receive") {
        var keep = await checkParcels(list, opts);
        if (!keep || !keep.length) return;
        list = keep;
      }
      var here = BAR_GPS[action] ? await gps(BAR_GPS[action]) : null;
      for (var i = 0; i < list.length; i += 200) await station(list.slice(i, i + 200), action, "", null, here);
    } catch (e) { msg(String(e.message || e), "error"); }
    finally { busy = false; render(); void flush(); }
  }
  async function sendTransit(list) {
    var rt = transitRoute(list); if (!rt) throw new Error("Pick parcels going to one city.");
    if (list.length > 200) throw new Error("A bilty can hold 200 parcels. Select 200 or fewer and send the rest as a second bilty.");
    var res = await biltyAsk(list.length, rt);
    if (!res) throw new Error("Not sent.");
    var ex = { to_city: rt.to, reference: res.reference };
    if (res.bilty_no) ex.bilty_no = String(res.bilty_no);
    await station(list, "transit", "", ex);
  }
  /* 11 Dec 2026: the bilty number is ours and automatic. The rider only says
     whether these go in a bilty he already sent today (same sack, not yet
     arrived) or a new one; the bus slip number is optional. */
  function biltyAsk(n, rt) {
    return new Promise(function (resolve) {
      var dialog = q("actionDialog"), box = q("reasonPresets"), ex = q("extraInput"), open = openBilties(rt.from, rt.to, rt.ret), go = q("dialogConfirm"), was = go.textContent;
      go.textContent = LANG === "ur" ? "Bilty bhejein" : "Send bilty";
      var when = function (b) { try { return new Date(b.sent_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Karachi" }); } catch (_) { return ""; } };
      q("dialogTitle").textContent = t("sendN", { n: n, city: rt.to });
      q("dialogText").textContent = open.length ? t("biltyAsk") : (LANG === "ur" ? "Nayi bilty banegi. Number khud lag jayega." : "A new bilty starts. Its number comes by itself.");
      q("dialogError").textContent = ""; q("reasonLabel").classList.add("hidden"); q("extraLabel").classList.remove("hidden");
      q("extraLabelText").textContent = t("biltySlip"); ex.type = "text"; ex.value = ""; ex.placeholder = LANG === "ur" ? "Jaise Daewoo 123456" : "e.g. Daewoo 123456";
      box.onclick = null; box.onchange = null; box.classList.add("bilty-pick");
      box.innerHTML = '<label class="bilty-opt"><input type="radio" name="biltyPick" value="" checked><span><b>' + esc(t("biltyNew")) + '</b><small>' + esc(t("biltyNewHelp")) + '</small></span></label>' +
        open.map(function (b) { return '<label class="bilty-opt"><input type="radio" name="biltyPick" value="' + esc(b.bilty_no) + '"><span><b>' + esc(t("biltyAdd", { n: b.bilty_no })) + '</b><small>' +
          esc(t("biltyAddHelp", { when: when(b), k: (b.awbs || []).length }) + (b.reference ? " · " + b.reference : "")) + '</small></span></label>'; }).join("");
      dialog.querySelector("form").onsubmit = null;
      dialog.returnValue = "cancel";
      dialog.onclose = function () {
        var ok = dialog.returnValue === "confirm", pick = box.querySelector("input[name=biltyPick]:checked");
        var out = ok ? { bilty_no: pick && pick.value ? Number(pick.value) : null, reference: ex.value.trim().slice(0, 80) } : null;
        go.textContent = was; box.classList.remove("bilty-pick"); box.innerHTML = ""; dialog.onclose = null; resolve(out);
      };
      dialog.showModal();
    });
  }
  async function outcome(awb, action) {
    if (busy || flushing || !authorized) return;
    busy = true; controls();
    var voiceNext = null;
    try {
      var p = data.parcels.find(function (x) { return x.awb === awb; }); if (!p) throw new Error("Parcel not found. Refresh.");
      var reason = "", extra = {}, location = null;
      if (action === "delivered") {
        var what = p.status === "Return out for delivery" ? "Confirm " + p.awb + " was handed back to the shipper." :
          p.awb + ": confirm the customer received it and you collected exactly " + money(payment(p).collectable) + ".";
        if (!await confirm(p.status === "Return out for delivery" ? t("returned") : t("delivered"), what)) return;
      } else if (action === "reattempt") {
        var d = R.day(new Date(Date.now() + 864e5)), dMin = today(), dMax = R.day(new Date(Date.now() + 14 * 864e5));
        var r = await confirm(t("reattempt"), "Why is it coming back to the station, and when to try again?", ["Customer asked for tomorrow", "Phone off", "Not at home", "Address incomplete"],
          { label: LANG === "ur" ? "Agli dafa kab" : "Next try", type: "date", value: d, min_value: dMin, max_value: dMax, required: true, min: 10, error: "Choose the next date." });
        if (!r) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(r.extra) || r.extra < dMin || r.extra > dMax) throw new Error("Choose a date between today and 14 days from now.");
        reason = r.reason; extra = { next_date: r.extra };
      } else if (action === "refused") {
        reason = await confirm(t("refused"), "What did the customer say?", ["Customer refused", "Wrong item ordered", "No money", "Fake order"]); if (!reason) return;
      } else if (action === "not_available") {
        reason = await confirm(t("notAvailable"), "What happened at this stop?", ["No answer on call", "Not at address", "Address not found", "Shop closed"]); if (!reason) return;
      }
      /* Where the rider is when it happens: a refusal or "not at home" is
         proof of a visit only with a place on it. */
      location = await gps(10000);
      /* 2 Dec 2026 (audit item 73): a delivery with no GPS point is the one the
         office cannot check, so it is asked once more. The server already
         saves it as deliveryLocation {unavailable: true}. */
      if (action === "delivered" && location && location.unavailable) {
        var ur0 = LANG === "ur";
        if (!await confirm(ur0 ? "GPS ke baghair deliver?" : "Deliver without GPS?",
          ur0 ? p.awb + ": is delivery ke saath jagah save nahi hogi. Office ise \"GPS nahi\" dekhega aur check kar sakta hai. Phir bhi deliver karein?"
              : p.awb + ": no location will be saved with this delivery. The office will see it marked \"No GPS\" and may check it. Deliver anyway?")) return;
      }
      await station([awb], action, reason === true ? "" : reason, extra, location);
      /* 18 Oct 2026: a refusal or "not available" is explained to the shipper
         in the rider's own voice. Mandatory; the status is already saved. */
      /* The recorder opens after this action is released (below), so the
         refusal itself is sent while the rider records. */
      if ((action === "refused" || action === "not_available") && voiceOn()) voiceNext = { p: p, action: action, reason: reason === true ? "" : reason, location: location };
      if (location && location.unavailable) msg(location.reason === "denied" ? t("geoOff") : "Saved without GPS. Server confirmation is still pending.", location.reason === "denied" ? "error" : "info");
      else if (location && location.accuracy > 100) msg("Saved. GPS was weak (±" + location.accuracy + " m), so the office sees the location as approximate.", "info");
      /* Audit item 72: the accuracy saved with the proof, said every time. */
      else if (location && location.accuracy != null) msg((LANG === "ur" ? "Save hua · GPS ±" : "Saved · GPS ±") + location.accuracy + " m", "info");
    } catch (e) { msg(String(e.message || e), "error"); voiceNext = null; }
    finally { busy = false; render(); void flush(); }
    /* Recorder after release: the saved refusal starts sending now, and the
       note follows it once NovaX has confirmed that status. */
    if (voiceNext) { try { await voiceCapture(voiceNext.p, voiceNext.action, voiceNext.reason, voiceNext.location); } catch (e) { msg(String(e && e.message || e || "Voice note could not open."), "error"); } }
  }
  async function swapAction(awb, result) {
    if (busy || flushing || !authorized) return;
    busy = true; controls();
    try {
      var p = data.parcels.find(function (x) { return x.awb.toUpperCase() === String(awb).toUpperCase(); });
      if (!p) throw new Error("Parcel not found. Refresh.");
      var pair = p.meta.swapPairAwb || "", reason = "";
      if (result === "exchanged") {
        if (!await confirm("Exchange done?", "1. Take the old item and put it in a bag.\n2. Stick return label " + pair + " on it, or write " + pair + " on the bag.\n3. Hand over the new item.\n\nConfirm only when you have the old item in your hand.")) return;
      } else {
        reason = await confirm("Exchange did not happen", "Keep the new item. It goes back to the merchant.", ["Customer does not have the old item", "Customer changed their mind", "Customer not available", "Address not found"]);
        if (!reason) return;
      }
      var location = await gps(result === "exchanged" ? 10000 : 0);   /* the server keeps the place of an exchange only */
      await save({ kind: "swap", awb: p.awb, outcome: result, reason: reason === true ? "" : reason, location: location });
    } catch (e) { msg(String(e.message || e), "error"); }
    finally { busy = false; render(); void flush(); }
  }
  /* A scanned or typed AWB lands where it belongs: selected if it is on this
     screen, otherwise the rider is told where it is (or that it is not his). */
  function ptabOf(p) {
    if (p.bucket === "out") return "out";
    if (p.bucket === "done") return "done";
    return { "Reattempt": "re", "Consignee not available": "na", "Refused": "rf" }[p.status] || "station";
  }
  function locate(awb) {
    awb = String(awb || "").toUpperCase();
    var scope = scopeNow(), p = data.parcels.find(function (x) { return x.awb.toUpperCase() === awb; });
    var fits = { collect: "pickup", receive: "incoming", station: "station", transit: "transit" }[scope];
    if (!p) { ping(awb + " is not on your station. Check the city on the label.", "error", [120]); return false; }
    if (pendingAwbs().has(awb)) { ping(awb + " is already saved.", "info"); return false; }
    if (fits && p.bucket === fits) {
      if (ui.view === "parcels") ui.ptab = ptabOf(p);
      ui.sel.add(p.awb); ui.selScope = scope; render();
      var el = document.querySelector('[data-awb="' + p.awb + '"]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: "center" });
      ping("✓ " + p.awb + " selected (" + ui.sel.size + ")", "ok", 30); return true;
    }
    var place = { pickup: "Process → To collect", incoming: "Process → Arriving", station: "My parcels → " + ({ re: "Reattempt", na: "Not available", rf: "Refused" }[ptabOf(p)] || "Station"), out: "My parcels → Out", transit: "Process → To send on", done: "Delivered" }[p.bucket] || p.status;
    ping(p.awb + " is in " + place + " (" + p.status + ").", "info"); return false;
  }

  /* ---- add to home screen ------------------------------------------------
     Android (Chrome, Samsung, Edge) hands us an install prompt to show when
     the rider taps Add. iPhone and the browsers that give no prompt get the
     steps for their own menu instead. Nothing shows once the app is running
     from the home screen, or after the rider says not now on this phone. */
  var installEvt = null, installStepsKey = "";
  function standalone() { try { return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true; } catch (_) { return false; } }
  /* Which steps to show. The menu is different in every browser, and several
     (in-app browsers, some phone makers' own) cannot do it at all: those are
     sent to Chrome, where it always works. */
  function installKind() {
    var ua = navigator.userAgent || "";
    if (/Android/i.test(ua)) {
      if (/; wv\)|FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|MicroMessenger|Snapchat|TikTok|MiuiBrowser|VivoBrowser|HeyTapBrowser|OppoBrowser|UCBrowser|PHX\//i.test(ua)) return "installOtherAndroid";
      if (/SamsungBrowser/i.test(ua)) return "installSamsung";
      if (/Firefox/i.test(ua)) return "installFirefox";
      if (/OPR\/|Opera/i.test(ua)) return "installOpera";
      if (/EdgA\//i.test(ua)) return "installEdge";
      return "installAndroid";
    }
    if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua) ? "installIosOther" : "installIos";
    return "installDesktop";
  }
  function installFlag(k) { try { return localStorage.getItem(k) === "1"; } catch (_) { return false; } }
  function paintInstall() {
    var card = q("installCard"); if (!card) return;
    /* a fresh prompt means the app is not installed (any more), whatever this phone remembered */
    var show = !DEMO && !standalone() && !installFlag("novaxRiderInstallHide") && (!!installEvt || !installFlag("novaxRiderInstalled"));
    card.classList.toggle("hidden", !show);
  }
  q("installBtn").onclick = async function () {
    if (installEvt) {
      var e = installEvt; installEvt = null;
      try { e.prompt(); await e.userChoice; } catch (_) {}
      installStepsKey = ""; q("installSteps").classList.add("hidden"); q("installChrome").classList.add("hidden");
      paintInstall(); return;
    }
    installStepsKey = installKind(); q("installSteps").textContent = t(installStepsKey); q("installSteps").classList.remove("hidden");
    q("installChrome").classList.toggle("hidden", !/Android/i.test(navigator.userAgent || ""));
  };
  q("installHide").onclick = function () { try { localStorage.setItem("novaxRiderInstallHide", "1"); } catch (_) {} q("installCard").classList.add("hidden"); };
  /* Chrome hands the prompt over only after about half a minute on the page.
     If the rider tapped Add before that and is reading the steps, tell him
     the button is ready now. */
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault(); installEvt = e;
    if (installStepsKey) { installStepsKey = "installReady"; q("installSteps").textContent = t("installReady"); q("installChrome").classList.add("hidden"); }
    paintInstall();
  });
  window.addEventListener("appinstalled", function () {
    installEvt = null; try { localStorage.setItem("novaxRiderInstalled", "1"); } catch (_) {}
    paintInstall(); ping(t("installDone"), "ok", 30);
  });
  paintInstall();

  /* ---- Process (27 Oct 2026) ---------------------------------------------
     One place to work a pile of parcels: type, paste or scan tracking
     numbers in any shape -- N7810390, n7810390, 7810390, with or without
     commas, even run together -- and each 7-digit run becomes one AWB with
     the commas put in for you. The app then says what can happen to them
     here and does it in one tap: receive the sack, take everything out for
     delivery, collect. It uses the same saved actions as the other tabs, so
     offline saving, retries and the office log all still apply. */
  var PROC = { list: [], why: {}, asked: {}, over: 0, showAll: false }, PROC_MAX = 200, PROC_SHOW = 50;
  function procParse(raw, typing) {
    var out = [], tail = "", bad = [];
    String(raw || "").split(/[^0-9]+/).forEach(function (run, i, all) {
      if (!run) return;
      while (run.length >= 7) { out.push("N" + run.slice(0, 7)); run = run.slice(7); }
      if (run) { if (typing && i === all.length - 1) tail = run; else bad.push(run); }
    });
    PROC.bad = bad;
    var seen = {}; out = out.filter(function (a) { if (seen[a]) return false; seen[a] = true; return true; });
    /* 28 Nov 2026 audit: 500 pasted numbers drew 500 rows (50,000 px). The
       list takes PROC_MAX at a time; the rest are named, not dropped silently. */
    if (out.length > PROC_MAX) { PROC.over = out.length - PROC_MAX; out = out.slice(0, PROC_MAX); }
    else if (out.length < PROC_MAX) PROC.over = 0;   /* the box was cut to 200: keep saying so until it shrinks */
    if (out.length <= PROC_SHOW) PROC.showAll = false;
    return { awbs: out, tail: tail };
  }
  function procKind(p, mine, a) {
    if (!p) {
      var oa = (OOA || []).filter(function (x) { return String(x.awb).toUpperCase() === a; })[0], w = PROC.why[a];
      if (oa) return { k: "missing", why: (LANG === "ur" ? "Office ne service area se bahar kaha" : "Office marked out of service area") + (oa.reason ? ": " + oa.reason : "") + (LANG === "ur" ? " · office ko call karein" : " · call the office") };
      if (w) return { k: "missing", why: (LANG === "ur" ? "Office mein: " : "In the office system: ") + w.status + (w.reason ? " (" + w.reason + ")" : "") + (LANG === "ur" ? " · office ko call karein" : " · call the office") };
      return { k: "missing", why: LANG === "ur" ? "Aap ke station par nahi" : "Not at your station" };
    }
    if (pendingAwbs().has(p.awb.toUpperCase())) return { k: "saved", why: LANG === "ur" ? "Pehle se save" : "Already saved, sending" };
    if (p.bucket === "incoming" && hubWait(p)) return { k: "wait", why: t(p.meta.atHub ? "waitAtHub" : "waitHub", { hub: p.meta.atHub || p.meta.hub }) };
    if (p.bucket === "incoming") {
      var hub = p.meta && p.meta.hub && mine.indexOf(String(p.city).toLowerCase()) < 0;
      return { k: "receive", hub: !!hub, why: hub ? (LANG === "ur" ? "Hub par lein, phir " + p.city + " bhejein" : "Receive at the hub, then send to " + p.city) : (LANG === "ur" ? "Aa raha hai" : "Arriving") };
    }
    if (p.bucket === "station") { var lk = outLock(p); return lk ? { k: "locked", why: lk } : { k: "out", later: !!laterDay(p), why: laterDay(p) ? (LANG === "ur" ? "Customer ne " + dayLabel(laterDay(p)) + " kaha" : "Customer asked for " + dayLabel(laterDay(p))) : (LANG === "ur" ? "Station par" : "At station") }; }
    if (p.bucket === "pickup") return { k: "collect", why: LANG === "ur" ? "Uthana hai" : "To collect" };
    if (p.bucket === "transit") return { k: "transit", why: (LANG === "ur" ? "Bhejna hai: " : "To send to ") + nextStop(p) + (nextStop(p) !== p.city && p.status !== "Ready for return" ? " (" + p.city + ")" : "") };
    if (p.bucket === "out") return { k: "isout", why: p.heldBy ? (LANG === "ur" ? p.heldBy + " ke paas" : "Out with " + p.heldBy) : (LANG === "ur" ? "Pehle se bahar" : "Already out for delivery") };
    if (p.bucket === "done") return { k: "done", why: LANG === "ur" ? "Deliver ho chuka" : "Delivered" };
    return { k: "other", why: p.status };
  }
  function procPaint() {
    var host = q("procList"), plan = q("procPlan"); if (!host || !plan) return;
    var mine = (data.rider && data.rider.cities || []).map(function (c) { return String(c).toLowerCase(); });
    var rows = PROC.list.map(function (a) { var p = data.parcels.find(function (x) { return x.awb.toUpperCase() === a; }); return { awb: a, p: p, s: procKind(p, mine, a) }; });
    var tone = { receive: "warn", out: "ok", collect: "warn", transit: "warn", locked: "bad", missing: "bad", isout: "", done: "", saved: "", other: "", wait: "" };
    var ask = rows.filter(function (r) { return !r.p && !PROC.asked[r.awb]; }).map(function (r) { return r.awb; });
    if (ask.length) {
      ask.forEach(function (a) { PROC.asked[a] = 1; });
      try {
        Promise.resolve(sb.rpc("rider_awb_why", { p_awbs: ask })).then(function (r) {
          if (r && !r.error && Array.isArray(r.data) && r.data.length) { r.data.forEach(function (x) { PROC.why[String(x.awb).toUpperCase()] = x; }); procPaint(); }
        }, function () {});
      } catch (_) {}
    }
    var shown = PROC.showAll ? rows : rows.slice(0, PROC_SHOW);
    host.innerHTML = shown.map(function (r) {
      return '<div class="proc-row"><b class="awbx">' + esc(r.awb) + '</b><span class="proc-who">' + esc(r.p ? (r.p.consignee || "") + (r.p.city ? " · " + r.p.city : "") : "") + '</span>' +
        '<span class="tg ' + (tone[r.s.k] || "") + '">' + esc(r.s.why) + '</span><button type="button" class="proc-x" data-proc-del="' + esc(r.awb) + '" aria-label="Remove ' + esc(r.awb) + '">\u00d7</button></div>';
    }).join("") + (rows.length > shown.length ? '<button type="button" class="btn secondary full" data-proc-more>' + esc(LANG === "ur" ? "Baqi " + (rows.length - shown.length) + " bhi dikhayein" : "Show the other " + (rows.length - shown.length)) + '</button>' : "");
    var by = function (k) { return rows.filter(function (r) { return r.s.k === k; }); };
    var rec = by("receive"), recLocal = rec.filter(function (r) { return !r.s.hub; }), outs = by("out"), col = by("collect"), tr = by("transit");
    var b = [];
    if (outs.length) b.push('<button class="btn proc-go" type="button" data-write data-proc="out">' + esc((LANG === "ur" ? "Delivery ke liye nikalein: " : "Take out for delivery: ") + outs.length) + '</button>');
    if (rec.length) b.push('<button class="btn proc-go secondary" type="button" data-write data-proc="receive">' + esc((LANG === "ur" ? "Receive karein: " : "Receive: ") + rec.length) + (rec.length > recLocal.length ? esc(LANG === "ur" ? " (" + (rec.length - recLocal.length) + " aage bhejne wale)" : " (" + (rec.length - recLocal.length) + " to send on)") : "") + '</button>');
    if (recLocal.length) b.push('<button class="btn proc-go" type="button" data-write data-proc="recout">' + esc((LANG === "ur" ? "Receive karke nikalein: " : "Receive and take out: ") + recLocal.length) + '</button>');
    if (col.length) b.push('<button class="btn proc-go secondary" type="button" data-write data-proc="collect">' + esc((LANG === "ur" ? "Uthayein: " : "Collect: ") + col.length) + '</button>');
    if (tr.length) {
      var byCity = {}; tr.forEach(function (r) { var to = nextStop(r.p); (byCity[to] = byCity[to] || []).push(r.p.awb); });
      Object.keys(byCity).forEach(function (to) { b.push('<button class="btn proc-go secondary" type="button" data-write data-sendall="' + esc(to) + '" data-awbs="' + esc(byCity[to].join(",")) + '">' + esc(t("sendN", { n: byCity[to].length, city: to })) + '</button>'); });
    }
    var outs2 = by("isout").filter(function (r) { return !r.p.heldBy; });
    if (outs2.length) b.push('<button class="btn proc-go secondary" type="button" data-proc-view="parcels">' + esc(LANG === "ur" ? outs2.length + " aap ke paas · Mere parcel kholen" : outs2.length + " out with you · open My parcels to mark the result") + '</button>');
    procCountPaint(rows.length);
    plan.innerHTML = b.join("") || (rows.length ? '<p class="empty">' + esc(LANG === "ur" ? "Inn par yahan kuch nahi ho sakta." : "Nothing to do here for these numbers.") + '</p>' : "");
    controls();
  }
  function procCountPaint(n) {
    var count = q("procCount"); if (count) {
      /* 3 Nov 2026 audit: a half-typed or short number used to sit in the box
         looking counted. Say which pieces are not a whole tracking number. */
      var bad = (PROC.bad || []).slice(0, 3);
      count.textContent = (n ? (n + (LANG === "ur" ? " number" : n === 1 ? " number" : " numbers")) : "") +
        (PROC.over ? (LANG === "ur" ? " · " + PROC_MAX + " se zyada ek saath nahi. Yeh process karein, phir baqi " + PROC.over + " paste karein" : " · " + PROC_MAX + " at a time. Process these, then paste the other " + PROC.over) : "") +
        (bad.length ? (n ? " · " : "") + (LANG === "ur" ? "Adhoora: " : "Not a full number: ") + bad.join(", ") + ((PROC.bad || []).length > 3 ? " …" : "") : "");
      count.classList.toggle("proc-bad", bad.length > 0 || PROC.over > 0);
    }
  }
  function procSetFromInput(typing) {
    var el = q("procInput"); if (!el) return;
    var r = procParse(el.value, typing);
    /* Redraw only when the numbers change: tapping a button first blurs the
       box, and redrawing then replaced the button under the finger, so the
       tap was lost (found 27 Oct with a real tap). */
    var changed = r.awbs.join() !== PROC.list.join();
    PROC.list = r.awbs;
    var parts = r.awbs.concat(PROC.bad || []);
    var formatted = parts.join(", ") + (r.tail ? (parts.length ? ", " : "") + r.tail : (typing && parts.length && /[0-9]$/.test(el.value) ? ", " : ""));
    if (el.value !== formatted && (typing || changed)) { el.value = formatted; try { el.setSelectionRange(formatted.length, formatted.length); } catch (_) {} }
    if (changed || typing) procPaint(); else procCountPaint(PROC.list.length);
  }
  function procAdd(awb) { var a = String(awb || "").toUpperCase().replace(/^N?/, "N"); if (!/^N\d{7}$/.test(a) || PROC.list.indexOf(a) > -1) return false;
    if (PROC.list.length >= PROC_MAX) { ping(LANG === "ur" ? PROC_MAX + " number ho gaye. Pehle inhe process karein." : PROC_MAX + " numbers in the list. Process these first.", "info"); return false; }
    PROC.list.push(a); var el = q("procInput"); if (el) el.value = PROC.list.join(", ") + ", "; procPaint(); return true; }
  async function procRun(mode) {
    if (busy || flushing || !authorized) return;
    var mine = (data.rider && data.rider.cities || []).map(function (c) { return String(c).toLowerCase(); });
    var rows = PROC.list.map(function (a) { var p = data.parcels.find(function (x) { return x.awb.toUpperCase() === a; }); return { awb: a, p: p, s: procKind(p, mine, a) }; });
    var pick = function (k) { return rows.filter(function (r) { return r.s.k === k; }).map(function (r) { return r.p.awb; }); };
    var recv = pick("receive"), recLocal = rows.filter(function (r) { return r.s.k === "receive" && !r.s.hub; }).map(function (r) { return r.p.awb; });
    var outs = pick("out"), col = pick("collect"), done = [];
    busy = true; controls();
    try {
      if (mode === "collect" && col.length) { for (var i = 0; i < col.length; i += 200) await station(col.slice(i, i + 200), "collect", "", null, await gps(BAR_GPS.collect)); done = col; }
      if (mode === "receive" && recv.length) { for (var j = 0; j < recv.length; j += 200) await station(recv.slice(j, j + 200), "receive", "", null, null); done = recv; }
      if (mode === "recout" && recLocal.length) {
        if (!await confirm(LANG === "ur" ? "Receive karke nikalein" : "Receive and take out", (LANG === "ur" ? recLocal.length + " parcel receive honge aur delivery ke liye nikal jayenge." : recLocal.length + " parcels are received at your station and taken out for delivery in one go."))) return;
        var here = await gps(BAR_GPS.out);
        for (var k = 0; k < recLocal.length; k += 200) await station(recLocal.slice(k, k + 200), "receive", "", null, null);
        for (var l = 0; l < recLocal.length; l += 200) await station(recLocal.slice(l, l + 200), "out", "", null, here);
        done = recLocal;
      }
      if (mode === "out" && outs.length) {
        var extra = rows.some(function (r) { return r.s.k === "out" && r.p && r.p.status === "Reattempt"; }) ? { early: true } : null;
        var here2 = await gps(BAR_GPS.out);
        for (var m = 0; m < outs.length; m += 200) await station(outs.slice(m, m + 200), "out", "", extra, here2);
        done = outs;
      }
      if (done.length) {
        PROC.list = PROC.list.filter(function (a) { return done.map(function (d) { return d.toUpperCase(); }).indexOf(a) < 0; });
        var el = q("procInput"); if (el) el.value = PROC.list.length ? PROC.list.join(", ") + ", " : "";
      }
    } catch (e) { msg(String(e.message || e), "error"); }
    finally { busy = false; render(); procPaint(); void flush(); }
  }

  /* ---- scanning ---------------------------------------------------------- */
  var scanSession = null;
  function awbFrom(raw) { var v = String(raw || "").trim(); var m = v.match(/[?&]awb=([A-Za-z0-9-]{3,50})/); if (m) v = m[1]; return /^[a-z0-9-]{3,50}$/i.test(v) ? v.toUpperCase() : ""; }
  /* 2 Dec 2026 (audit items 64-65): three different signals, and a switch.
     ok = one high beep and a short buzz; again = a soft tick, nothing added;
     wrong = two low beeps and a long double buzz. Sound and buzz can be turned
     off from the scanner (kept on this phone). */
  function scanSound() { try { return localStorage.getItem("nvRiderScanSound") !== "off"; } catch (_) { return true; } }
  function tone(freq, at, len, vol) { var A = window.AudioContext || window.webkitAudioContext; if (!A) return; var ctx = beep.ctx || (beep.ctx = new A()), o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = freq; g.gain.value = vol; o.connect(g); g.connect(ctx.destination); o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + len); }
  function beep(kind) {
    if (!scanSound()) return;
    try {
      if (kind === "wrong") { tone(440, 0, 0.12, 0.1); tone(330, 0.17, 0.16, 0.1); if (navigator.vibrate) navigator.vibrate([90, 60, 90]); }
      else if (kind === "again") { tone(900, 0, 0.03, 0.04); }
      else { tone(1400, 0, 0.07, 0.08); if (navigator.vibrate) navigator.vibrate(30); }
    } catch (_) {}
  }
  function stopScan() {
    if (!scanSession) return; var s = scanSession; scanSession = null; clearInterval(s.loop);
    try { s.stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (_) {}
    if (s.ov && s.ov.parentNode) s.ov.parentNode.removeChild(s.ov);
  }
  /* 4 Nov 2026: iPhones (and Firefox) have no built-in BarcodeDetector, so
     Scan only ever said "not available" there. barcode-detector (ZXing in
     WebAssembly, MIT, free) gives the same API; it is fetched on the first
     Scan, only on those phones. */
  var BD_SRC = "https://cdn.jsdelivr.net/npm/barcode-detector@3.2.2/dist/iife/polyfill.min.js";
  function loadBarcode() {
    if (window.BarcodeDetector) return Promise.resolve(true);
    if (loadBarcode.p) return loadBarcode.p;
    loadBarcode.p = new Promise(function (ok) {
      var s = document.createElement("script"), t0 = setTimeout(function () { ok(!!window.BarcodeDetector); }, 20000);
      s.src = BD_SRC; s.async = true; s.crossOrigin = "anonymous";
      s.onload = function () { clearTimeout(t0); ok(!!window.BarcodeDetector); };
      s.onerror = function () { clearTimeout(t0); loadBarcode.p = null; ok(false); };
      document.head.appendChild(s);
    });
    return loadBarcode.p;
  }
  function typeBox() { return ui.view === "process" ? q("procInput") : q("riderSearch"); }
  async function startScan() {
    if (scanSession) return;
    if (!window.BarcodeDetector) { ping(LANG === "ur" ? "Scanner tayyar ho raha hai…" : "Getting the scanner ready…", "info"); await loadBarcode(); }
    if (!window.BarcodeDetector || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (window.BarcodeDetector) { q("scanFile").click(); return; }
      msg(LANG === "ur" ? "Scanner load nahi hua. Internet check karein, ya numbers box mein likhein." : "The scanner could not load. Check the internet and try again, or type the numbers in the box.", "info");
      try { typeBox().focus(); } catch (_) {} return;
    }
    var formats = []; try { var sup = await BarcodeDetector.getSupportedFormats(); formats = ["code_128", "code_39", "ean_13", "qr_code"].filter(function (f) { return sup.includes(f); }); } catch (_) {}
    if (!formats.length) { msg("This phone cannot read barcodes. Type the numbers in the box instead.", "info"); try { typeBox().focus(); } catch (_) {} return; }
    var stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }); }
    catch (_) { msg("Camera permission was not given. Take a photo of the barcode instead.", "info"); q("scanFile").click(); return; }
    var ov = document.createElement("div"); ov.className = "scan-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-label", "Barcode scanner");
    var ur = LANG === "ur", sndLabel = function () { return scanSound() ? (ur ? "Awaaz: on" : "Sound: on") : (ur ? "Awaaz: off" : "Sound: off"); };
    ov.innerHTML = '<video playsinline muted autoplay></video><div class="scan-frame" aria-hidden="true"></div><div class="scan-panel"><p class="scan-status" role="status" aria-live="polite">' + (ur ? "Har AWB barcode par camera rakhein." : "Point at each AWB barcode.") + '</p><p class="scan-last" aria-live="polite"></p><p class="scan-list"></p><div class="actions"><button class="btn secondary" type="button" data-scan-sound aria-pressed="' + (scanSound() ? "true" : "false") + '">' + sndLabel() + '</button><button class="btn" type="button" data-scan-done>Done</button></div></div>';
    document.body.appendChild(ov);
    var video = ov.querySelector("video"); video.srcObject = stream; try { await video.play(); } catch (_) {}
    var detector = new BarcodeDetector({ formats: formats }), working = false, seen = [], lastAt = {};
    scanSession = { stream: stream, ov: ov, loop: null };
    ov.querySelector("[data-scan-done]").onclick = stopScan;
    ov.querySelector("[data-scan-sound]").onclick = function () {
      try { localStorage.setItem("nvRiderScanSound", scanSound() ? "off" : "on"); } catch (_) {}
      this.textContent = sndLabel(); this.setAttribute("aria-pressed", scanSound() ? "true" : "false");
    };
    /* What the scan means for this rider, said in the panel. */
    var mineCities = function () { return (data.rider && data.rider.cities || []).map(function (c) { return String(c).toLowerCase(); }); };
    var say = function (kind, text) { var el = ov.querySelector(".scan-last"); el.className = "scan-last is-" + kind; el.textContent = text; };
    scanSession.loop = setInterval(async function () {
      if (!scanSession || working || video.readyState < 2) return; working = true;
      try {
        (await detector.detect(video)).map(function (c) { return awbFrom(c.rawValue); }).filter(Boolean).forEach(function (awb) {
          /* The camera sees a label several times a second: one signal per
             label per 2.5 s. A label shown again after that is a re-scan. */
          var now = Date.now(); if (lastAt[awb] && now - lastAt[awb] < 2500) { lastAt[awb] = now; return; } lastAt[awb] = now;
          if (ui.view === "process") {
            var a = String(awb).toUpperCase().replace(/^N?/, "N");
            if (PROC.list.indexOf(a) > -1) { beep("again"); say("again", a + (ur ? " · pehle se list mein hai" : " · already in the list")); return; }
            var p = data.parcels.find(function (x) { return x.awb.toUpperCase() === a; }), kd = procKind(p, mineCities(), a);
            if (PROC.list.length >= PROC_MAX) { procAdd(awb); return; }
            if (!procAdd(awb)) { beep("wrong"); say("wrong", a + (ur ? " · yeh AWB number nahi lagta" : " · not a NovaX AWB number")); return; }
            if (seen.indexOf(a) < 0) seen.push(a);
            var bad = ["missing", "done", "isout", "locked", "other"].indexOf(kd.k) > -1;
            if (bad) { beep("wrong"); say("wrong", a + " · " + kd.why); }
            else if (kd.k === "saved") { beep("again"); say("again", a + " · " + kd.why); }
            else { beep("ok"); say("ok", a + " · " + kd.why); }
          } else {
            if (seen.indexOf(awb) > -1) { beep("again"); say("again", awb + (ur ? " · pehle se chuna hua" : " · already selected")); return; }
            seen.push(awb); beep("ok"); locate(awb); say("ok", awb);
          }
          ov.querySelector(".scan-status").textContent = (ui.view === "process" ? PROC.list.length + " in the list" : ui.sel.size + " selected") + ". Keep scanning, or tap Done.";
          ov.querySelector(".scan-list").textContent = seen.slice(-4).reverse().join("  ·  ");
        });
      } catch (_) {}
      working = false;
    }, 250);
  }
  q("scanFile").onchange = async function () {
    var file = q("scanFile").files[0], bitmap; if (!file) return;
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error("Photo is too large. Use a closer photo or type the AWB.");
      var sup = await BarcodeDetector.getSupportedFormats(), formats = ["code_128", "code_39", "ean_13", "qr_code"].filter(function (f) { return sup.includes(f); });
      bitmap = await createImageBitmap(file); var found = await new BarcodeDetector({ formats: formats }).detect(bitmap);
      var values = found.map(function (b) { return awbFrom(b.rawValue); }).filter(Boolean);
      if (!values.length) throw new Error("No AWB barcode found. Try a clear photo or type the last 4 digits.");
      values.forEach(function (v) { if (ui.view === "process") procAdd(v); else locate(v); });
    } catch (e) { msg(String(e.message || e), "error"); } finally { if (bitmap) bitmap.close(); q("scanFile").value = ""; }
  };

  /* ---- events ------------------------------------------------------------ */
  q("expenseForm").onsubmit = async function (e) {
    e.preventDefault(); if (busy || flushing) return; busy = true; controls();
    try {
      var amount = Number(q("expenseAmount").value);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 100000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) throw new Error("Enter an amount from Rs 0.01 to Rs 100,000, with at most two decimal places.");
      /* 10 Dec 2026 (Aisha): no list to pick from. The rider writes what the money went on. */
      var note = q("expenseNote").value.trim();
      if (note.length < 3) { q("expenseNote").focus(); throw new Error(t("expNoteNeed")); }
      await save({ kind: "expense", amount: amount, category: "Other", note: note }, "expenseResult");
      q("expenseAmount").value = ""; q("expenseNote").value = "";
    } catch (err) { msg(String(err.message || err), "error", "expenseResult"); }
    finally { busy = false; render(); void flush(); }
  };
  q("depositCashBtn").onclick = async function () {
    if (busy || flushing || cashJobs().length || !connected || !navigator.onLine) return;
    busy = true; controls();
    try {
      var method = q("depositMethod").value, ref = normRef(q("depositRef").value);
      if (method !== "Cash to office" && ref.length < 4) throw new Error("Enter the transaction ID from the " + method + " receipt.");
      var r = await sb.rpc("rider_cash_summary"); if (r.error) throw r.error; data.cash = r.data;
      if (!data.cash.count || data.cash.review) throw new Error("No reconciled cash is available. Contact the office.");
      var c = data.cash;
      if (!await confirm(LANG === "ur" ? "Cash jama karwane ki tasdeeq" : "Confirm today's cash handover",
        LANG === "ur" ? "Aap ne " + money(c.net) + " " + method + " se bheje" + (ref ? ". Transaction ID: " + ref + " (receipt se mila lein)" : "") + ". COD " + money(c.gross) + ", kharche " + money(c.expenses) + ". Office tasdeeq karega."
          : "You sent " + money(c.net) + " by " + method + (ref ? ". Transaction ID: " + ref + " (check it matches the receipt)" : "") + ". Gross COD " + money(c.gross) + ", less expenses " + money(c.expenses) + ". The office confirms receipt.")) return;
      await save({ kind: "deposit", gross: c.gross, expenses: c.expenses, net: c.net, method: method, reference: ref }, "cashResult");
      q("depositRef").value = ""; paintRef();
    } catch (e) { msg(String(e.message || e), "error", "cashResult"); }
    finally { busy = false; render(); void flush(); }
  };
  /* 2 Dec 2026 (audit item 76): a transaction ID is saved without spaces and
     in capitals ("tx 12 ab" and "TX12AB" are one receipt), and what will be
     saved is shown under the box as it is typed or pasted. */
  function normRef(v) { return String(v || "").replace(/[\s\u200b-\u200d\ufeff]+/g, "").toUpperCase().slice(0, 80); }
  function paintRef() {
    var box = q("depositRef"), raw = box.value, n = normRef(raw), el = q("depositRefSaw");
    if (!el) { el = document.createElement("small"); el.id = "depositRefSaw"; el.className = "ref-saw"; el.setAttribute("aria-live", "polite"); box.insertAdjacentElement("afterend", el); }
    el.textContent = n ? (LANG === "ur" ? "Save hoga: " : "Will be saved as: ") + n : "";
  }
  q("depositRef").addEventListener("input", paintRef);
  q("depositRef").addEventListener("paste", function () { setTimeout(paintRef, 0); });
  q("riderSearch").oninput = applySearch;
  q("procInput").addEventListener("input", function () { procSetFromInput(true); });
  q("procInput").addEventListener("paste", function () { setTimeout(function () { procSetFromInput(false); }, 0); });
  q("procInput").addEventListener("blur", function () { procSetFromInput(false); });
  q("procClear").onclick = function () { PROC.list = []; PROC.over = 0; PROC.showAll = false; q("procInput").value = ""; procPaint(); q("procInput").focus(); };
  q("procScan").onclick = function () { void startScan(); };
  q("view-process").addEventListener("click", function (e) {
    if (e.target.closest("[data-proc-more]")) { PROC.showAll = true; procPaint(); return; }
    var del = e.target.closest("[data-proc-del]");
    if (del) { var a = del.getAttribute("data-proc-del"); PROC.list = PROC.list.filter(function (x) { return x !== a; }); q("procInput").value = PROC.list.length ? PROC.list.join(", ") + ", " : ""; procPaint(); return; }
    var go = e.target.closest("[data-proc]"); if (go) { void procRun(go.getAttribute("data-proc")); return; }
    var v = e.target.closest("[data-proc-view]"); if (v) { ui.view = v.getAttribute("data-proc-view"); ui.sel.clear(); ui.selScope = ""; render(); window.scrollTo(0, 0); }
  });
  q("riderSearch").onkeydown = function (e) {
    if (e.key !== "Enter") return; e.preventDefault();
    var raw = q("riderSearch").value.trim(); if (!raw) return;
    applySearch();
    var digits = raw.replace(/\D/g, ""), up = raw.toUpperCase();
    var exact = data.parcels.find(function (p) { return p.awb.toUpperCase() === up; });
    if (exact) { if (locate(exact.awb)) q("riderSearch").value = ""; applySearch(); return; }
    if (digits.length >= 3) {
      var hits = shownCards();
      if (hits.length === 1) { if (locate(hits[0].dataset.awb)) q("riderSearch").value = ""; applySearch(); }
      else msg(hits.length ? hits.length + " parcels end in " + digits + ". Type more digits." : "No parcel ends in " + digits + " here.", "info");
    }
  };
  q("scanBtn").onclick = function () { void startScan(); };
  q("refreshBtn").onclick = function () { void load(false); };
  q("retryBtn").onclick = function () { if (authorized) void load(false); else void boot(); };
  q("langBtn").onclick = function () { LANG = LANG === "ur" ? "en" : "ur"; try { localStorage.setItem("novaxRiderLang", LANG); } catch (_) {} render(); paintWords(); };
  q("actionGo").onclick = function () { void runBar(); };
  q("actionClear").onclick = function () { ui.sel.clear(); ui.selScope = ""; render(); };
  document.addEventListener("toggle", function (e) {
    var d = e.target; if (d && d.matches && d.matches("details[data-batch]")) ui.openBatch[d.dataset.batch] = d.open;
    if (d && d.matches && d.matches("details.man-awb[data-awb]")) ui.openAwb[d.dataset.awb] = d.open;
    if (d && d.matches && d.matches("details.today-row[data-today]")) ui.openToday[d.dataset.today] = d.open;
    if (d && d.matches && d.matches("details[data-route]")) ui.routeOpen = d.open;
    if (d && d.matches && d.matches("details[data-fold=stuck]")) ui.openStuck = d.open;
  }, true);
  /* The collect checklist updates its own section only: a full render()
     would rebuild the list under the rider's thumb. */
  function pickPaint(sec) {
    if (!sec) return;
    var boxes = Array.from(sec.querySelectorAll("[data-pick-awb]")), on = boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.getAttribute("data-pick-awb"); });
    boxes.forEach(function (b) { var a = b.getAttribute("data-pick-awb"); if (b.checked) ui.pickOff.delete(a); else ui.pickOff.add(a); });
    var sum = sec.querySelector("[data-pick-sum]"); if (sum) sum.textContent = t("pickChoose", { n: on.length, all: boxes.length });
    var btn = sec.querySelector("[data-collect-awbs]");
    if (btn) { btn.setAttribute("data-collect-awbs", on.join(",")); btn.toggleAttribute("data-blocked", !on.length); btn.disabled = !on.length || busy || flushing || !authorized; btn.textContent = on.length ? t("collectN", { n: on.length }) : t("pickNoneMsg"); }
  }
  document.addEventListener("change", function (e) {
    var pb = e.target.closest && e.target.closest("[data-pick-awb]");
    if (pb) { pickPaint(pb.closest(".shipper")); return; }
  });
  document.addEventListener("toggle", function (e) {
    var d = e.target; if (!d || !d.matches || !d.matches("details[data-pick-shop]")) return;
    ui.pickOpen[d.getAttribute("data-pick-shop")] = d.open;
  }, true);
  document.addEventListener("change", function (e) {
    var cb = e.target.closest && e.target.closest("[data-pick]"); if (!cb) return;
    var awb = cb.dataset.pick;
    if (cb.checked) { ui.sel.add(awb); ui.selScope = scopeNow(); } else ui.sel.delete(awb);
    var card2 = cb.closest(".parcel"); if (card2) card2.classList.toggle("picked", cb.checked);
    paintBar(); controls();
  });
  document.addEventListener("click", async function (e) {
    /* Tapping a card's top row (AWB and status) ticks its box: a 30 px box is
       a small target on a bike with gloves on. Links and buttons keep their own job. */
    var head = e.target.closest(".parcel-head");
    if (head && !e.target.closest("input,button,a,label")) {
      var hcb = head.querySelector("[data-pick]");
      if (hcb && !hcb.disabled) { hcb.checked = !hcb.checked; hcb.dispatchEvent(new Event("change", { bubbles: true })); }
      if (hcb) return;
    }
    var retry = e.target.closest("[data-retry]");
    if (retry) { if (busy || flushing || !authorized) return; try { await lock(function () { queue.change(retry.dataset.retry, { state: "pending", error: "" }); }); render(); void flush(); } catch (err) { msg(String(err.message || err), "error"); } return; }
    var dis = e.target.closest("[data-discard]");
    if (dis) {
      if (busy || flushing || !authorized) return;
      var jk = dis.dataset.discard, job = jobs().find(function (j) { return j.key === jk; });
      if (!job) return;
      if (!navigator.onLine) { msg("Connect to the internet first, so the office has a record of what was removed.", "error"); return; }
      if (!await confirm("Remove this saved action?", "Only do this after the office has checked it. It will not be sent to NovaX, and the office keeps a record that it was removed.")) return;
      busy = true; controls();
      try {
        var lr = await sb.rpc("rider_queue_discard", { p_key: job.key, p_kind: job.kind, p_detail: job });
        if (lr.error) throw lr.error;
        await lock(function () { queue.remove(job.key); });
        ping("Removed. The office has a record of it.", "ok", 30);
      } catch (err) { msg("Could not remove it: " + String(err.message || err), "error"); }
      finally { busy = false; render(); }
      return;
    }
    var to1 = e.target.closest("[data-takeout]");
    if (to1) { if (to1.disabled || busy || flushing || !authorized) return; ui.sel = new Set([to1.dataset.takeout]); ui.selScope = "station"; void runBar(); return; }
    var sw = e.target.closest("[data-swap]"); if (sw) { if (!sw.disabled) void swapAction(sw.dataset.awb, sw.dataset.swap); return; }
    var act = e.target.closest("[data-act]"); if (act) { if (!act.disabled) void outcome(act.dataset.awb, act.dataset.act); return; }
    var all = e.target.closest("[data-selall]");
    if (all) {
      var room = 200 - ui.sel.size, skipped = 0;
      String(all.dataset.awbs || "").split(",").filter(Boolean).forEach(function (a) {
        var cardEl = Array.from(document.querySelectorAll('.view:not(.hidden) [data-awb="' + a + '"]')).find(function (el) { return !el.hidden && !el.closest(".hidden"); });
        var cb = cardEl && cardEl.querySelector("[data-pick]");
        if (!cb || cb.disabled || ui.sel.has(a)) return;
        if (room <= 0) { skipped++; return; }
        ui.sel.add(a); room--;
      });
      ui.selScope = scopeNow(); render();
      if (skipped) ping("200 selected — the most one action can carry. Send these, then select the rest.", "info");
      return;
    }
    /* 3 Nov 2026: one-tap Receive (a whole sack) and Collect (a whole shipper) */
    var recv = e.target.closest("[data-recv-awbs]");
    if (recv) { void bulkAct("receive", String(recv.getAttribute("data-recv-awbs") || "").split(",").filter(Boolean), { unticked: recv.hasAttribute("data-recv-loose") }); return; }
    var pset = e.target.closest("[data-pick-set]");
    if (pset) {
      var psec = pset.closest(".shipper"), want = pset.getAttribute("data-pick-set") === "all";
      if (psec) Array.from(psec.querySelectorAll("[data-pick-awb]")).forEach(function (b) { b.checked = want; });
      pickPaint(psec); return;
    }
    var coll = e.target.closest("[data-collect-awbs]");
    if (coll) {
      var cl = String(coll.getAttribute("data-collect-awbs") || "").split(",").filter(Boolean), call = Number(coll.getAttribute("data-collect-all") || cl.length);
      if (!cl.length) { msg(t("pickNoneMsg"), "error"); return; }
      /* Fewer than booked: say what happens to the rest before marking. */
      if (cl.length < call && !(await confirm(t("pickPartT", { n: cl.length, all: call }), t("pickPartX", { n: cl.length, left: call - cl.length })))) return;
      /* The ones left behind start ticked again at the next pickup. */
      var csec = coll.closest(".shipper");
      if (csec) Array.from(csec.querySelectorAll("[data-pick-awb]")).forEach(function (b) { ui.pickOff.delete(b.getAttribute("data-pick-awb")); });
      void bulkAct("collect", cl);
      return;
    }
    var send = e.target.closest("[data-sendall]");
    if (send) {
      if (busy || flushing || !authorized) return;
      ui.sel = new Set(String(send.dataset.awbs || "").split(",").filter(Boolean)); ui.selScope = "transit";
      busy = true; controls();
      try { await sendTransit(Array.from(ui.sel)); ui.sel.clear(); ui.selScope = ""; }
      catch (err) { if (String(err.message) !== "Not sent.") msg(String(err.message || err), "error"); }
      finally { busy = false; render(); void flush(); }
      return;
    }
    var vr = e.target.closest("[data-vrec]");
    if (vr) {
      var vawb = String(vr.dataset.vrec).toUpperCase(), vp = data.parcels.find(function (x) { return x.awb.toUpperCase() === vawb; });
      if (!vp) { msg(t("voiceGone"), "error"); return; }
      if (!q("voiceDialog").open) void voiceCapture(vp, vr.dataset.vstatus === "Refused" ? "refused" : "not_available", "", null).then(function () { loadToday(); }).catch(function () {});
      return;
    }
    var go = e.target.closest("[data-goto]");
    if (go) { var g = go.dataset.goto.split(":"); ui.view = g[0]; if (g[1]) ui.tab[g[0]] = g[1]; if (g[0] === "parcels" && g[1]) ui.ptab = g[1]; ui.sel.clear(); ui.selScope = ""; q("riderSearch").value = ""; render(); window.scrollTo(0, 0); return; }
    var ptb = e.target.closest("[data-ptab]");
    if (ptb) { ui.ptab = ptb.dataset.ptab; ui.sel.clear(); ui.selScope = ""; q("riderSearch").value = ""; render(); var tb = q("pTabs"); if (tb && window.scrollY > tb.offsetTop) window.scrollTo(0, tb.offsetTop - 70); return; }
    var tab = e.target.closest("[data-tab]");
    if (tab) { var p = tab.dataset.tab.split(":"); ui.tab[p[0]] = p[1]; ui.sel.clear(); ui.selScope = ""; q("riderSearch").value = ""; render(); return; }
    var view = e.target.closest("[data-view]");
    if (view) {
      ui.view = view.dataset.view; ui.sel.clear(); ui.selScope = ""; q("riderSearch").value = ""; render(); window.scrollTo(0, 0);
      if (ui.view === "money" && Date.now() - lastFull > 30000) void load(true);   /* cash figures are not in the 15-second check */
      return;
    }
  });
  q("logoutBtn").onclick = async function () {
    if (DEMO) { location.href = "index.html"; return; }
    if (busy || flushing) { msg("Wait for the current action before signing out.", "info"); return; }
    try {
      if (jobs().length && !await confirm("Saved actions remain", "Some actions are not confirmed. They stay attached to this rider on this phone and cannot send under another rider. Contact the office before clearing browser data. Sign out?")) return;
      var r = await sb.auth.signOut({ scope: "local" }); if (r.error) throw r.error;
      store.removeItem(cacheKey); authorized = false; forgetNote(); location.replace(SIGNIN_URL);
    } catch (e) { msg("Sign-out failed: " + String(e.message || e), "error"); }
  };
  /* The homepage is the one sign-in for every role. "for=rider" lets it greet
     a rider as a rider. The note below is what its Sign in buttons read to
     send a signed-in rider straight back here; it is written only for this
     login and removed when this login ends, so the next person on the same
     phone is never pointed at the wrong page. */
  var SIGNIN_URL = "index.html?for=rider#signin";
  function rememberNote(email) {
    if (DEMO) return;
    try { localStorage.setItem("novaxSession", JSON.stringify({ role: "rider", email: email || "", uid: userId, client_id: null, rider_id: riderId, at: Date.now() })); } catch (_) {}
  }
  function forgetNote() {
    if (DEMO) return;
    try { var n = JSON.parse(localStorage.getItem("novaxSession") || "null"); if (!n || !n.uid || n.uid === userId) localStorage.removeItem("novaxSession"); } catch (_) {}
  }
  async function boot() {
    try {
      if (!sb || !R || !P) throw new Error("A required app file did not load. Reconnect and reload.");
      var s = await sb.auth.getSession(); if (s.error) throw s.error; if (!s.data.session) { location.replace(SIGNIN_URL); return; }
      userId = s.data.session.user.id;
      var profile = await sb.from("profiles").select("role,status,rider_id").eq("id", userId).single();
      if (profile.error && !navigator.onLine) {
        var remembered = JSON.parse(store.getItem("novaxRiderIdentity:" + userId) || "null");
        if (remembered && remembered.user === userId && Date.now() - remembered.at < 864e5) profile = { data: remembered.profile };
      }
      if (profile.error) throw profile.error;
      if (profile.data && String(profile.data.role).toLowerCase() === "sales") { location.replace("sales.html"); return; }
      if (profile.data && String(profile.data.role).toLowerCase() === "support") { location.replace("care.html"); return; }
      if (!profile.data || String(profile.data.role).toLowerCase() !== "rider" || String(profile.data.status).toLowerCase() !== "active" || !profile.data.rider_id) throw new Error("This account is not an active rider. Contact the office.");
      riderId = profile.data.rider_id; queue = new R.Queue(store, userId, riderId); void voiceRefresh().then(function () { paintVoiceQueue(); render(); void voiceFlush(); }); cacheKey = "novaxRiderStation:v1:" + userId + ":" + riderId; jobs(); authorized = true;
      if (navigator.onLine) { try { store.setItem("novaxRiderIdentity:" + userId, JSON.stringify({ user: userId, at: Date.now(), profile: profile.data })); } catch (_) {} }
      rememberNote(s.data.session.user.email);
      try { var cached = JSON.parse(store.getItem(cacheKey) || "null"); if (cached && cached.user === userId && cached.rider === riderId) { data = cached.data; data.cash = null; lastSync = cached.at; render(); q("gate").classList.add("hidden"); } } catch (_) {}
      if (store.getItem("novaxRiderQueue")) msg("Legacy saved updates exist on this phone. The office must review them; they will not be sent under an unverified rider.", "error");
      if (authSubscription) authSubscription.unsubscribe();
      authSubscription = sb.auth.onAuthStateChange(function (event, session) {
        if (event === "SIGNED_OUT" || session && session.user.id !== userId) {
          authorized = false; connected = false; data = { rider: null, parcels: [], batches: [], cash: null };
          q("gate").classList.remove("hidden"); failGate("Your session changed. Sign in again.");
          try { store.removeItem(cacheKey); store.removeItem("novaxRiderIdentity:" + userId); } catch (_) {} if (event === "SIGNED_OUT") forgetNote(); geoStop(); controls();
        }
      }).data.subscription;
      await load(true);
      if (!connected && data.rider) msg("Offline. Showing your last saved station.", "error");
    } catch (e) { authorized = false; failGate(String(e.message || e)); }
  }
  /* ---- staying current (14 Oct 2026) -------------------------------------
     The app used to download the whole station (about 310 KB for Lahore)
     once a minute, and again every time the rider came back from WhatsApp,
     a call or Maps. Now it asks every 15 seconds whether anything changed,
     which costs a few bytes, and downloads only when something did, or at
     least every 3 minutes for the cash figures. If the server has no such
     check it falls back to the old download once a minute. */
  /* Remote sign-out (28 Nov 2026). Admin → Edit Users → "Sign out on all
     phones" deletes the login's sessions. Every 3 minutes, and when the app
     comes back to the front, ask the server whether this session still exists;
     if it says no (401/403, not a network error) sign out here at once. */
  var revokeAt = 0;
  async function revokeCheck() {
    if (!authorized || !navigator.onLine || Date.now() - revokeAt < 60000) return;
    revokeAt = Date.now();
    try {
      var u = await sb.auth.getUser(), e = u && u.error, st = e && (e.status || 0);
      /* 10 Dec 2026: riders were signed out every few days. An expired access
         token (phone asleep, network still waking) answers 403 "invalid JWT",
         which this check took for a deleted login. Only a login the server
         says no longer exists signs the phone out now. */
      var code = String(e && (e.code || e.name) || "");
      if (e && (code === "session_not_found" || code === "user_not_found" || code === "user_banned" || (code === "AuthSessionMissingError" && (st === 401 || st === 403 || st === 404)))) {
        await sb.auth.signOut({ scope: "local" });   // fires SIGNED_OUT: the gate closes and this phone's cache is cleared
      }
    } catch (_) {}
  }
  setInterval(function () { if (!document.hidden) void revokeCheck(); }, 180000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) void revokeCheck(); });
  var CHECK_MS = 15000, FULL_MS = 180000;
  async function check() {
    if (document.hidden || !authorized || loading || busy || flushing || checking) return;
    if (!navigator.onLine) { paintNetwork(); return; }
    var age = Date.now() - lastFull;
    if (stampOff || !data.stamp) { if (age >= 60000) void load(true); else paintNetwork(); return; }
    if (age >= FULL_MS) { void load(true); return; }
    checking = true;
    try {
      var r; try { r = await sb.rpc("rider_station_stamp"); } catch (e) { r = { error: e }; }
      if (r.error) {
        if (R.retryable(r.error)) { connected = false; return; }
        if (/PGRST202|could not find the function/i.test(String(r.error.code || "") + " " + String(r.error.message || ""))) stampOff = true;
        void load(true); return;   /* a refusal (blocked, signed out): the full load says why */
      }
      connected = true;
      if (r.data !== data.stamp) void load(true); else lastSync = Date.now();
    } finally { checking = false; paintNetwork(); }
  }
  window.addEventListener("online", function () { void load(true); void voiceFlush(); });
  window.addEventListener("offline", function () { connected = false; controls(); });
  window.addEventListener("storage", function (e) { if (queue && e.key === queue.key && authorized) render(); });
  document.addEventListener("visibilitychange", function () { if (document.hidden) { stopScan(); geoSync(); } else { paintNetwork(); geoSync(); void check(); } });
  setInterval(function () { paintNetwork(); void check(); }, CHECK_MS);
  if (!DEMO && "serviceWorker" in navigator && !new URLSearchParams(location.search).has("nosw")) navigator.serviceWorker.register("/sw.js").catch(function () { msg("Offline app files could not be saved. Avoid reloading without signal.", "error"); });
  /* ---- preview: the station that lives in this page's memory -------------- */
  function demoClient() {
    var now = Date.now(), iso = function (h) { return new Date(now - (h || 0) * 36e5).toISOString(); }, n = 0, rows = [], batches = [], expenses = [], deposits = [];
    var me = "demo-rider", up = function (a) { return String(a || "").toUpperCase(); };
    /* 11 Dec 2026: ?demo=fsd is the Faisalabad rider (sends to the Lahore hub); plain ?demo=1 is the Lahore hub */
    var FSD = /[?&]demo=fsd\b/.test(location.search), HOME = FSD ? "Faisalabad" : "Lahore", biltySeq = 15;
    var SH = { z: { name: "Zeb Store", phone: "0300 0000001", address: "Shop 14, Main Boulevard, Gulberg, Lahore" }, a: { name: "Anarkali Fabrics", phone: "0300 0000002", address: "Shop 3, New Anarkali, Lahore" },
               k: { name: "Karachi Kicks", phone: "0300 0000003", address: "Tariq Road, Karachi" } };
    /* 28 Nov 2026: the Karachi shipper is the merchant preview's Sana's Closet,
       and three of its parcels are the same N9000002-4 the merchant and the
       customer tracker show (nv-demo-data.js). Every other sample parcel is
       N91xxxxx, so no AWB here means something else in another preview. */
    var DD = window.NVDemo || null;
    if (DD) SH.k = { name: DD.shipper.name, phone: DD.shipper.phone, address: DD.shipper.address };
    var WHO = ["Ayesha K.", "Bilal R.", "Sana M.", "Hamza T.", "Fatima N.", "Usman J.", "Maryam S.", "Ali Z.", "Hira B.", "Omar F."];
    var AT = ["House 12, Block C, Johar Town", "Flat 4, Street 9, Model Town", "House 88, Phase 5, DHA Lahore", "Shop 6, Liberty Market, Gulberg", "House 31, Wapda Town", "House 7, Iqbal Town"];
    function add(bucket, status, origin, city, hours, sh, x) {
      n++; var p = { id: "demo-" + n, awb: "N" + (9100000 + n), client_id: "demo-" + sh, rider_id: null, consignee: WHO[n % WHO.length], phone: "0300 0000" + String(100 + n),
        address: AT[n % AT.length], city: city, origin: origin, cod_amount: 950 + (n * 170) % 2400, status: status, bucket: bucket, status_since: iso(hours), updated_at: iso(hours), delivered_at: null,
        held_by: null, outside: false, meta: { weight: "0.5 kg" }, exception: "", customer_reply: null, attempts: 0, shipper: Object.assign({ from_request: false }, SH[sh]) };
      Object.keys(x || {}).forEach(function (k) { p[k] = x[k]; }); rows.push(p); return p;
    }
    if (FSD) {
      SH.f = { name: "Lyallpur Lawn", phone: "0300 0000004", address: "Shop 21, Kotwali Road, Faisalabad" };
      add("pickup", "New booked", "Faisalabad", "Faisalabad", 2, "f"); add("pickup", "New booked", "Faisalabad", "Rawalpindi", 2, "f");
      var early = [add("x", "Parcel now in transit", "Faisalabad", "Islamabad", 4, "f", { bucket: null, meta: { hub: "Lahore", transitBatch: "FAI-LAH-B14", biltyNo: 14 } }).awb,
                   add("x", "Parcel now in transit", "Faisalabad", "Lahore", 4, "f", { bucket: null, meta: { transitBatch: "FAI-LAH-B14", biltyNo: 14 } }).awb,
                   add("x", "Parcel now in transit", "Faisalabad", "Karachi", 4, "f", { bucket: null, meta: { hub: "Lahore", transitBatch: "FAI-LAH-B14", biltyNo: 14 } }).awb];
      add("transit", "Collected by rider", "Faisalabad", "Islamabad", 1, "f", { next_stop: "Lahore" }); add("transit", "Collected by rider", "Faisalabad", "Islamabad", 1, "f", { next_stop: "Lahore" });
      add("transit", "Collected by rider", "Faisalabad", "Karachi", 1, "f", { next_stop: "Lahore" }); add("transit", "Collected by rider", "Faisalabad", "Lahore", 1, "f", { next_stop: "Lahore" });
      add("transit", "Collected by rider", "Faisalabad", "Multan", 1, "f", { next_stop: "Lahore" });
      add("station", "Parcel received at destination", "Faisalabad", "Faisalabad", 3, "f");
      batches.push({ code: "FAI-LAH-B14", bilty_no: 14, kind: "forward", from_city: "Faisalabad", to_city: "Lahore", reference: "", sent_by: "Demo Rider", awbs: early, received: [], status: "Sent", sent_at: iso(4), mine: true });
    } else {
    add("pickup", "New booked", "Lahore", "Lahore", 3, "z"); add("pickup", "New booked", "Lahore", "Lahore", 3, "z"); add("pickup", "New booked", "Lahore", "Karachi", 2, "z");
    add("pickup", "New booked", "Lahore", "Lahore", 20, "a"); add("pickup", "New booked", "Lahore", "Islamabad", 20, "a");
    var coming = [0, 0, 0, 0].map(function () { return add("incoming", "Parcel now in transit", "Karachi", "Lahore", 5, "k", { meta: { weight: "1 kg", transitBatch: "KAR-LAH-DEMO" } }).awb; });
    add("incoming", "Return in transit", "Lahore", "Karachi", 40, "a");
    for (var i = 0; i < 4; i++) add("station", "Parcel received at destination", "Karachi", "Lahore", 5 + i, "k");
    add("station", "Parcel received at destination", "Lahore", "Lahore", 4, "z", { cod_amount: 0, meta: { weight: "0.5 kg", paymentMode: "Prepaid" } });
    add("station", "Parcel received at destination", "Lahore", "Lahore", 6, "a", { customer_reply: { choice: "call_first", note: "", at: iso(1) } });
    add("station", "Reattempt", "Karachi", "Lahore", 20, "k", { attempts: 1, exception: "Customer asked for tomorrow", meta: { weight: "0.5 kg", steps: ["Reattempt"], nextAttempt: R.day(new Date(now + 864e5)) } });
    add("station", "Refused", "Karachi", "Lahore", 20, "k", { attempts: 1, exception: "Customer refused" }); add("station", "Refused", "Lahore", "Lahore", 30, "a", { attempts: 1, exception: "No money" });
    for (i = 0; i < 3; i++) add("out", "Parcel out for delivery", i ? "Karachi" : "Lahore", "Lahore", 2, i ? "k" : "z", { attempts: 1, rider_id: me });
    add("transit", "Collected by rider", "Lahore", "Karachi", 6, "z", { next_stop: "Karachi" }); add("transit", "Collected by rider", "Lahore", "Karachi", 6, "a", { next_stop: "Karachi" }); add("transit", "Collected by rider", "Lahore", "Islamabad", 7, "a", { next_stop: "Islamabad" });
    add("done", "Delivered", "Karachi", "Lahore", 1, "k", { rider_id: me, delivered_at: iso(1), attempts: 1 }); add("done", "Delivered", "Lahore", "Lahore", 2, "z", { rider_id: me, delivered_at: iso(2), attempts: 1 });
    batches.push({ code: "KAR-LAH-DEMO", bilty_no: 12, kind: "forward", from_city: "Karachi", to_city: "Lahore", reference: "Daewoo 558812", sent_by: "Karachi office", awbs: coming.slice(), received: [], status: "Sent", sent_at: iso(5) });
    /* the Faisalabad sack: one parcel for Lahore, two the hub sends on */
    var fsdIn = [add("incoming", "Parcel now in transit", "Faisalabad", "Lahore", 3, "a", { meta: { weight: "1 kg", transitBatch: "FAI-LAH-B14", biltyNo: 14 } }).awb,
                 add("incoming", "Parcel now in transit", "Faisalabad", "Islamabad", 3, "a", { meta: { weight: "1 kg", hub: "Lahore", transitBatch: "FAI-LAH-B14", biltyNo: 14 } }).awb,
                 add("incoming", "Parcel now in transit", "Faisalabad", "Karachi", 3, "a", { meta: { weight: "0.5 kg", hub: "Lahore", transitBatch: "FAI-LAH-B14", biltyNo: 14 } }).awb];
    batches.push({ code: "FAI-LAH-B14", bilty_no: 14, kind: "forward", from_city: "Faisalabad", to_city: "Lahore", reference: "Faisal Movers 3391", sent_by: "Zawar", awbs: fsdIn, received: [], status: "Sent", sent_at: iso(3) });
    batches.push({ code: "LAH-KAR-B15", bilty_no: 15, kind: "forward", from_city: "Lahore", to_city: "Karachi", reference: "", sent_by: "Demo Rider", awbs: ["N9100090", "N9100091"], received: [], status: "Sent", sent_at: iso(2), mine: true });
    }
    /* The shared parcels: same AWB, customer, address and COD as the merchant
       preview. Found by where they sit, so the counts above do not change. */
    function shared(p, awb, x) {
      var d = DD && DD.byAwb(awb); if (!p || !d) return;
      var old = p.awb;
      Object.assign(p, { awb: d.awb, consignee: d.consignee, phone: d.phone, address: d.address, cod_amount: d.cod }, x || {});
      p.meta = Object.assign({}, p.meta, { weight: d.kg });
      if (d.exception) p.exception = d.exception;
      batches.forEach(function (b) { b.awbs = b.awbs.map(function (a) { return a === old ? d.awb : a; }); });
      coming = coming.map(function (a) { return a === old ? d.awb : a; });
    }
    var fromK = function (bucket, status) { return rows.filter(function (p) { return p.bucket === bucket && p.client_id === "demo-k" && (!status || p.status === status); })[0]; };
    shared(fromK("out"), "N9000002", { customer_reply: { choice: "call_first", note: "", at: iso(40 / 60) } });
    shared(fromK("incoming", "Parcel now in transit"), "N9000003");
    shared(fromK("station", "Refused"), "N9000004");
    function copy(v) { return JSON.parse(JSON.stringify(v)); }
    function put(p, status, bucket) { p.status = status; p.bucket = bucket; p.status_since = p.updated_at = iso(0); }
    function cash() {
      var hand = rows.filter(function (p) { return p.status === "Delivered" && p.cod_amount > 0 && !p._hand; }), g = hand.reduce(function (t, p) { return t + p.cod_amount; }, 0);
      var x = expenses.reduce(function (t, e) { return t + (e.settled ? 0 : e.amount); }, 0), row = function (p) { return { awb: p.awb, consignee: p.consignee, city: p.city, cod: p.cod_amount, delivered_at: p.delivered_at }; };
      return { gross: g, expenses: x, net: Math.max(0, g - x), count: hand.length, pending: deposits.reduce(function (t, d) { return t + d.net; }, 0), review: x > g, hand_rows: hand.map(row), pending_rows: deposits, confirmed_rows: [], expense_rows: expenses };
    }
    var rev = 1;   /* the preview's answer to "has anything changed?" */
    /* A made-up morning in Lahore: out from the station, two deliveries, one refusal. */
    var route = (function () {
      var A = function (n) { return (rows[n - 1] || {}).awb || ""; };   /* the n-th sample parcel, whatever its AWB became */
      var st = [{ h: 3, action: "out", awbs: [A(20), A(21), A(22), A(26), A(27)], lat: 31.5204, lng: 74.3587, acc: 12 },
        { h: 2, action: "delivered", awbs: [A(27)], lat: 31.5102, lng: 74.3431, acc: 9, km: 1.86 },
        { h: 1.5, action: "refused", awbs: [A(19)], lat: 31.4983, lng: 74.3302, acc: 16, km: 1.8 },
        { h: 1, action: "delivered", awbs: [A(26)], lat: 31.4721, lng: 74.2717, acc: 11, km: 6.27 }];
      return { day: R.day(new Date()), km: 9.9, n: st.length, gps: st.length, same: 0, stops: st.map(function (s) { var o = Object.assign({ at: iso(s.h) }, s); delete o.h; return o; }) };
    })();
    function act(a) {
      rev++;
      var codes = (a.p_awbs || []).map(up), ex = a.p_extra || {}, moved = [], batch = null;
      var bno = null;
      if (a.p_action === "transit") {
        var join = ex.bilty_no ? batches.filter(function (b) { return String(b.bilty_no) === String(ex.bilty_no); })[0] : null;
        if (join) { codes.forEach(function (c) { if (join.awbs.indexOf(c) < 0) join.awbs.push(c); }); batch = join.code; bno = join.bilty_no; }
        else {
          bno = ++biltySeq;
          batch = HOME.slice(0, 3).toUpperCase() + "-" + String(ex.to_city || "").replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase() + "-B" + bno;
          batches.unshift({ code: batch, bilty_no: bno, kind: "forward", from_city: HOME, to_city: ex.to_city, reference: ex.reference || "", sent_by: "Demo Rider", awbs: codes, received: [], status: "Sent", sent_at: iso(0), mine: true });
        }
      }
      codes.forEach(function (code) {
        var p = rows.filter(function (r) { return up(r.awb) === code && r.bucket; })[0]; if (!p) return;
        var back = /^Return/.test(p.status), local = String(p.city).toLowerCase() === HOME.toLowerCase();
        if (a.p_action === "collect") { put(p, local ? "Parcel received at destination" : "Collected by rider", local ? "station" : "transit"); if (!local) p.next_stop = FSD ? "Lahore" : p.city; }
        else if (a.p_action === "receive" && p.meta && p.meta.hub && !local) { put(p, "Parcel now in transit", "transit"); p.meta.atHub = p.meta.hub; p.next_stop = p.city;
          batches.forEach(function (b) { if (b.awbs.indexOf(code) > -1 && b.received.indexOf(code) < 0) { b.received.push(code); b.status = b.received.length === b.awbs.length ? "Received" : "Partly received"; } }); }
        else if (a.p_action === "receive") { put(p, back ? "Return received at origin" : "Parcel received at destination", "station");
          batches.forEach(function (b) { if (b.awbs.indexOf(code) > -1 && b.received.indexOf(code) < 0) { b.received.push(code); b.status = b.received.length === b.awbs.length ? "Received" : "Partly received"; } }); }
        else if (a.p_action === "out") { put(p, back ? "Return out for delivery" : "Parcel out for delivery", "out"); p.attempts++; p.rider_id = me; }
        else if (a.p_action === "delivered") { if (back) put(p, "Return to shipper", null); else { put(p, "Delivered", "done"); p.delivered_at = iso(0); p.rider_id = me; } }
        else if (a.p_action === "reattempt") { put(p, "Reattempt", "station"); p.exception = a.p_reason || ""; p.meta.nextAttempt = ex.next_date; p.meta.steps = (p.meta.steps || []).concat(["Reattempt"]); }
        else if (a.p_action === "refused") { put(p, "Refused", "station"); p.exception = a.p_reason || ""; }
        else if (a.p_action === "not_available") { put(p, back ? "Return received at origin" : "Consignee not available", "station"); p.exception = a.p_reason || ""; }
        else if (a.p_action === "transit") { put(p, "Parcel now in transit", null); p.meta = Object.assign({}, p.meta, { transitBatch: batch, biltyNo: bno }); delete p.meta.atHub; }
        moved.push(p.awb);
      });
      return { action: a.p_action, count: moved.length, moved: moved, batch: batch, bilty_no: bno };
    }
    function rpc(name, a) {
      a = a || {}; var d = {};
      if (name === "rider_station_view") d = { rider: { id: me, name: "Demo Rider", branch: HOME + (FSD ? "" : " Hub"), cities: [HOME], cash_limit: 75000 }, parcels: rows.filter(function (p) { return p.bucket; }),
        batches: batches.filter(function (b) { return b.mine || b.status !== "Received"; }), route: route, stamp: "demo-" + rev, server_time: iso(0) };
      else if (name === "rider_station_stamp") d = "demo-" + rev;
      else if (name === "rider_cash_summary") d = cash();
      else if (name === "rider_today") d = rows.filter(function (p) { return /Delivered|Refused|Consignee not available/.test(p.status); }).slice(0, 6).map(function (p, i) {
          return { awb: p.awb, consignee: p.consignee, city: p.city, to_status: p.status, changed_at: iso((i + 1) * 0.5), voice: p.status === "Delivered" ? null : (i === 0 ? "missing" : i % 2 ? "sent" : "skipped"),
                   address: p.address, phone: p.phone, cod_amount: p.cod_amount, payment_mode: (p.meta && p.meta.paymentMode) || "COD", shop: (p.shipper && p.shipper.name) || "Karachi Kicks" }; });
      else if (name === "rider_out_of_area") d = [{ awb: "N9100099", consignee: "Awais Mehmood", city: "Lahore", address: "Near veterinary hospital, Daultala, Gujar Khan", phone: "03001234599", cod_amount: 1380, payment_mode: "COD", shop: "Karachi Kicks", reason: "Address is outside Lahore", changed_at: iso(60) }];
      else if (name === "rider_awb_why") d = [];
      else if (name === "rider_station_action") d = act(a);
      else if (name === "rider_add_expense") { expenses.unshift({ category: a.p_category, amount: Number(a.p_amount) || 0, note: a.p_note || "", expenseDate: R.day(new Date()), settled: false, createdAt: iso(0) }); d = { ok: true }; }
      else if (name === "rider_deposit_cash_v2") { var c = cash(), hand = rows.filter(function (p) { return p.status === "Delivered" && p.cod_amount > 0 && !p._hand; });
        hand.forEach(function (p) { p._hand = true; }); expenses.forEach(function (e) { e.settled = true; });
        deposits.push({ batch: a.p_batch_key, net: c.net, gross: c.gross, expenses: c.expenses, method: a.p_method, reference: a.p_reference, at: iso(0), parcels: hand.length, awbs: hand.map(function (p) { return p.awb; }) }); d = { net: c.net }; }
      else d = { ok: true };
      return Promise.resolve({ data: copy(d), error: null });
    }
    var session = { data: { session: { user: { id: "demo-user", email: "" } } }, error: null };
    return { rpc: rpc,
      storage: { from: function () { return { upload: function (path) { return Promise.resolve({ data: { path: path }, error: null }); } }; } },
      auth: { getSession: function () { return Promise.resolve(session); }, signOut: function () { return Promise.resolve({ error: null }); }, onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; } },
      from: function () { var o = { select: function () { return o; }, eq: function () { return o; }, single: function () { return Promise.resolve({ data: { role: "rider", status: "active", rider_id: me }, error: null }); } }; return o; } };
  }
  if (DEMO) {
    q("notice").insertAdjacentHTML("beforebegin", '<div class="demo-bar" data-t="demoBar" role="note"></div>');
    q("logoutBtn").setAttribute("data-t", "demoExit");
    /* a made-up number must never ring a real phone */
    document.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest("a.call"); if (!a) return;
      if (/^(tel:|https:\/\/wa\.me\/)/.test(a.getAttribute("href") || "")) { e.preventDefault(); e.stopPropagation(); ping(t("demoNoCall"), "info"); }
    }, true);
  }
  paintWords();
  void boot();
})();
