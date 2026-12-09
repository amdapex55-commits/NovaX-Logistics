/**
 * NovaX Merchant API — one base URL, one key, everything a shipper needs.
 *
 *   POST   /orders            book a parcel  (add "test":true to dry-run), get an AWB back
 *   GET    /orders            list your parcels
 *   GET    /orders/:awb       one parcel with its full status history
 *   POST   /orders/:awb/cancel cancel a parcel that has not been picked up
 *   GET    /invoices          your invoices
 *   GET    /wallet            COD balance and what is still in flight
 *   GET    /rates             delivery charge by city and weight (checkout quotes)
 *   PUT    /webhook           where we POST every status change (signed, retried)
 *   POST   /webhook/test      send sample status events to that address
 *   GET    /ping              key check
 *
 * AUTH: Authorization: Bearer nvx_live_...   (one credential, nothing else)
 *
 * Deployed with --no-verify-jwt on purpose: the old web-order-intake runs with
 * JWT verification ON, so a merchant needed our anon key AS WELL as their own
 * token, and their first request 401'd for a reason no error message explained.
 * The bearer key below is the only credential, and it is checked here.
 */
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

/* Logged for every call so a broken integration shows up as an error rate
   rather than a phone call. Failures here are swallowed on purpose -- a
   logging problem must never cost a merchant a booking. */
async function logCall(keyId: string | null, clientId: string | null,
                       route: string, method: string, status: number,
                       error: string | null, t0: number) {
  try {
    await fetch(`${SB_URL}/rest/v1/rpc/nv_api_log_request`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: SB_KEY, authorization: `Bearer ${SB_KEY}` },
      body: JSON.stringify({
        p_key_id: keyId, p_client_id: clientId, p_route: route, p_method: method,
        p_status: status, p_error: error, p_ms: Date.now() - t0,
      }),
    });
  } catch { /* never surfaces */ }
}

import { classify as classifyPayment, PREPAID_RE } from "../_shared/payment.ts";
import { unsafeDestination } from "../_shared/destination.ts";
import { stationName, STATIONS_SENTENCE } from "../_shared/stations.ts";

/* 2 Oct 2026: the success-path log write was fire-and-forget, and the runtime
   may stop a function once its response is sent, dropping the row. waitUntil
   keeps the instance alive until the write finishes without making the
   merchant wait for it. */
function keepAlive(p: Promise<unknown>) {
  try {
    const rt = (globalThis as any).EdgeRuntime;
    if (rt && typeof rt.waitUntil === "function") rt.waitUntil(p);
  } catch { /* never surfaces */ }
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
}
/** Every error looks the same, so a developer can branch on `error` alone. */
function fail(status: number, error: string, hint?: string) {
  return json({ ok: false, error, ...(hint ? { hint } : {}) }, status);
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      apikey: SB_KEY,
      authorization: `Bearer ${SB_KEY}`,
    },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: r.ok, status: r.status, data };
}

async function table(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    headers: { apikey: SB_KEY, authorization: `Bearer ${SB_KEY}` },
  });
  const data = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, data };
}

/* 4 Nov 2026: egress. One integration reads GET /orders/:awb about 10,000
   times a day, and select=* sent each parcel's whole meta (status history,
   edit history, quote: ~3.6 KB) when parcelOut() needs seven keys. These
   columns are all parcelOut() and the order routes read; meta is rebuilt
   from the same keys, with their JSON types kept (-> not ->>). */
const PARCEL_COLS = "id,awb,status,consignee,phone,city,address,cod_amount,fee,exception,booked_at,delivered_at,updated_at,invoice_id," +
  "m_category:meta->category,m_comments:meta->comments,m_paymentMode:meta->paymentMode,m_allowOpen:meta->allowOpen," +
  "m_orderId:meta->orderId,m_weight:meta->weight,m_steps:meta->steps";
function slimMeta(p: any) {
  if (!p) return p;
  const meta: Record<string, unknown> = {};
  for (const k of ["category", "comments", "paymentMode", "allowOpen", "orderId", "weight", "steps"]) {
    const v = p["m_" + k];
    if (v !== null && v !== undefined) meta[k] = v;
    delete p["m_" + k];
  }
  p.meta = meta;
  return p;
}

/** Public shape of a parcel. Deliberately small and stable: internal columns
 *  are not exposed, so we can change them without breaking a merchant. */
function parcelOut(p: any) {
  const payClass = classifyPayment({ cod_amount: p.cod_amount, payment_mode: p.meta && p.meta.paymentMode });
  return {
    awb: p.awb,
    status: p.status,
    consignee: p.consignee,
    phone: p.phone,
    city: p.city,
    address: p.address,
    cod_amount: Number(p.cod_amount || 0),
    delivery_fee: Number(p.fee || 0),
    exception: p.exception || null,
    /* Echo back what the merchant sent. Hayat Scents could not tell whether
       category/comments had been stored, because nothing came back. */
    product_details: (p.meta && p.meta.category) || null,
    comments: (p.meta && p.meta.comments) || null,
    payment_mode: (p.meta && p.meta.paymentMode) || (Number(p.cod_amount || 0) > 0 ? "COD" : "Non COD"),
    /* A parcel booked before payment_mode was validated can still carry a COD
       amount AND a prepaid marking. Returning only the contradictory pair left
       the merchant to notice it themselves, which is how 3 parcels worth
       Rs 11,099 reached the field. The conflict is now named in the response. */
    payment_conflict: payClass.conflict || undefined,
    payment_conflict_detail: payClass.conflict ? payClass.detail : undefined,
    collectable_amount: payClass.collectable,
    allow_open: (p.meta && p.meta.allowOpen) || "No",
    order_id: (p.meta && p.meta.orderId) || null,
    weight: (p.meta && p.meta.weight) || null,
    booked_at: p.booked_at,
    delivered_at: p.delivered_at || null,
    last_update: p.updated_at,
    tracking_url: `https://novaxlogistics.com/tracking.html?awb=${encodeURIComponent(p.awb)}`,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const started = Date.now();
  const url = new URL(req.url);
  /* Supabase does not present the path the same way in every environment --
     it can arrive as /functions/v1/api/ping or just /api/ping. Strip either
     prefix rather than assume one; guessing wrong makes every route 404 while
     auth still works, which is exactly what happened on the first deploy. */
  const path = url.pathname
    .replace(/^\/functions\/v1\/api/, "")
    .replace(/^\/api(?=\/|$)/, "")
    .replace(/\/+$/, "") || "/";

  /* The body is a stream and can only be read once. The booking rate limit
     needs to know whether this is a dry run BEFORE authenticating, and the
     handlers need the same body afterwards, so it is parsed here and passed
     down rather than read twice -- a second read yields an empty body and
     would break every real booking. */
  let body: any = null;
  if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
    body = await req.json().catch(() => null);
  }
  /* Strict, and loud about anything ambiguous. `test: 1` used to fall through
     to a REAL booking -- a developer who thought they were dry-running got a
     live parcel and a rider dispatched. Accepting truthy values instead would
     be worse (`test: "false"` is truthy), so anything that is not clearly
     yes or no is rejected with an explanation rather than guessed at. */
  const rawTest = body?.test;
  const isDryRun = rawTest === true || rawTest === "true";
  const testIsAmbiguous = rawTest !== undefined && rawTest !== null &&
    !(rawTest === true || rawTest === false || rawTest === "true" || rawTest === "false");

  const auth = req.headers.get("authorization") || "";
  const key = auth.replace(/^Bearer\s+/i, "").trim();
  if (!key) {
    return fail(401, "missing_api_key",
      "Send your key as: Authorization: Bearer nvx_live_...");
  }

  /* 6 Nov 2026: egress. GET /orders/:awb is ~11,000 calls a day (one
     integration polling every few minutes), and each made three round trips
     here: resolve the key, read the parcel, write the log. One RPC now does
     all three (nv_api_order_lookup, which calls nv_api_resolve_key_v2, so
     limits and inactive accounts behave the same). Bad keys, limits and
     errors return handled=false and fall through to the normal path below,
     which answers them exactly as before. */
  if (req.method === "GET" && /^\/orders\/[^/]+$/.test(path)) {
    const awb = decodeURIComponent(path.slice("/orders/".length)).toUpperCase();
    const fast = await rpc("nv_api_order_lookup", { p_key: key, p_awb: awb, p_route: path });
    const d: any = fast.ok ? fast.data : null;
    if (d && d.handled === true) {
      if (d.parcel) {
        const p = slimMeta(d.parcel);
        const steps = (p.meta && p.meta.steps) || [];
        return json({ ok: true, order: { ...parcelOut(p), history: steps } });
      }
      if (d.deleted_at) return fail(410, "order_deleted", `${awb} was deleted by NovaX on ${String(d.deleted_at).slice(0, 10)}. Stop tracking it.`);
      return fail(404, "order_not_found", `No parcel ${awb} on this account.`);
    }
  }

  /* Resolve, count and rate-check in one round trip. The limits are
     deliberately generous -- 1000 calls and 200 bookings an hour -- because
     the point is to stop a runaway loop on a merchant's side from dispatching
     riders to hundreds of parcels, not to ration anyone. Hayat Scents' busiest
     hour so far is well under a hundred calls. A dry-run booking does not
     count against the booking limit; it costs us nothing. */
  const isBooking = path === "/orders" && req.method === "POST" && !isDryRun;
  const who = await rpc("nv_api_resolve_key_v2", { p_key: key, p_is_booking: isBooking });
  const acct: any = who.ok ? (Array.isArray(who.data) ? who.data[0] : who.data) : null;

  if (!acct || acct.ok === false) {
    const e = acct?.error;
    if (e === "rate_limited" || e === "booking_rate_limited") {
      const retry = Number(acct.retry_after_seconds) || 60;
      await logCall(null, null, path, req.method, 429, e, started);
      return new Response(JSON.stringify({
        ok: false, error: e,
        hint: e === "booking_rate_limited"
          ? `Booking limit of ${acct.limit} parcels/hour reached. Retry in ${retry}s, or contact NovaX to raise it.`
          : `Rate limit of ${acct.limit} requests/hour reached. Retry in ${retry}s.`,
        retry_after_seconds: retry,
      }, null, 2), {
        status: 429,
        headers: { ...CORS, "content-type": "application/json", "retry-after": String(retry) },
      });
    }
    if (e === "account_inactive") {
      await logCall(null, null, path, req.method, 403, e, started);
      return fail(403, "account_inactive",
        "This NovaX account is deactivated, so its API keys are paused. Contact NovaX to reactivate it.");
    }
    await logCall(null, null, path, req.method, 401, "invalid_api_key", started);
    return fail(401, "invalid_api_key",
      "That key is not recognised or has been revoked.");
  }
  const clientId: string = acct.client_id;
  const keyId: string = acct.key_id;
  /* Dry runs are logged under their own route so admin_api_health's booking
     count means real parcels. The first test run reported bookings=1 for a
     call that created nothing. */
  const logRoute = isDryRun && path === "/orders" ? "/orders:test" : path;

  /* One log line per call, taken from the response actually returned, so the
     health view reflects what the merchant saw rather than what we intended.
     Fire-and-forget: awaiting it would add a round trip to every booking. */
  const logResult = (res: Response, errCode?: string | null) => {
    try {
      /* Read the real error code out of the response rather than logging a
         generic "error" -- the whole point of the log is being able to see
         that a merchant is hitting missing_fields, not that something failed.
         res.clone() so the body the merchant receives is untouched. */
      if (errCode !== undefined) {
        keepAlive(logCall(keyId, clientId, logRoute, req.method, res.status, res.status >= 400 ? errCode : null, started));
      } else if (res.status >= 400) {
        keepAlive(res.clone().json()
          .then((j: any) => logCall(keyId, clientId, logRoute, req.method, res.status, j?.error ?? "error", started))
          .catch(() => logCall(keyId, clientId, logRoute, req.method, res.status, "error", started)));
      } else {
        keepAlive(logCall(keyId, clientId, logRoute, req.method, res.status, null, started));
      }
    } catch { /* never surfaces */ }
    return res;
  };

  try {
    const out = await (async (): Promise<Response> => {
    // ---------------------------------------------------------------- ping --
    if (path === "/ping" || path === "/") {
      return json({ ok: true, account: acct.client_name, webhook: acct.webhook_url || null });
    }

    // -------------------------------------------------------------- orders --
    if (path === "/orders" && req.method === "POST") {
      const b = body as any;
      if (!b) return fail(400, "invalid_json", "Body must be JSON.");

      const missing = ["consignee", "phone", "city", "address"]
        .filter((f) => !String(b[f] ?? "").trim());
      if (missing.length) {
        return fail(422, "missing_fields",
          `Required: ${missing.join(", ")}. cod_amount defaults to 0 for prepaid orders.`);
      }

      if (testIsAmbiguous) {
        return fail(422, "invalid_test_flag",
          `"test" must be true or false. Received ${JSON.stringify(rawTest)}. ` +
          `Nothing was booked -- send "test": true to dry-run, or omit it to book for real.`);
      }

      /* NovaX delivers to its stations only (_shared/stations.ts: the four
         pickup cities plus the eight delivery stations opened 17 Oct 2026).
         Accepting an order for anywhere else meant a merchant's customer
         waited for a parcel that could never be delivered, and the merchant
         found out days later. Better to refuse it at the door and say where we
         do go. The city is booked under the station's own name ("yousaf wala"
         -> "Yousuf Wala") so the riders' city lists match it. */
      const destCity = stationName(b.city);
      if (!destCity) {
        return fail(422, "city_not_served",
          `We do not deliver to "${String(b.city).trim()}" yet. NovaX currently serves ${STATIONS_SENTENCE}.`);
      }

      const cod = Number(b.cod_amount ?? 0);
      if (!isFinite(cod) || cod < 0) return fail(422, "invalid_cod_amount", "cod_amount must be 0 or more.");

      /* payment_mode used to be ignored entirely and derived from cod_amount,
         so a merchant who sent "payment_mode":"Prepaid" got no error and no
         effect. It is now honoured, under one rule from Aisha: prepaid only
         means anything when nothing is collected at the door. Sending prepaid
         WITH a COD amount is a contradiction and is refused rather than
         silently resolved one way or the other. */
      /* One pattern, shared with nv-payment.js via _shared/payment.ts, so the
         API and the portal cannot disagree about what "prepaid" looks like. */
      const rawMode = String(b.payment_mode ?? "").trim();
      if (rawMode) {
        const isPrepaid = PREPAID_RE.test(rawMode);
        const isCod = rawMode.toLowerCase() === "cod";
        if (!isPrepaid && !isCod) {
          return fail(422, "invalid_payment_mode",
            `payment_mode must be "COD" or "Prepaid". Received ${JSON.stringify(rawMode)}.`);
        }
        if (isPrepaid && cod > 0) {
          return fail(422, "prepaid_with_cod",
            `A prepaid order cannot have a cod_amount. Send "cod_amount": 0 for prepaid, ` +
            `or leave payment_mode as "COD". Nothing was booked.`);
        }
        if (isCod && cod === 0) {
          return fail(422, "cod_without_amount",
            `"payment_mode": "COD" needs a cod_amount above 0. Send the amount to collect, ` +
            `or use "payment_mode": "Prepaid" with "cod_amount": 0. Nothing was booked.`);
        }
      }

      /* Optional extras. nv_book_parcel_core has no parameter for either, so
         they are attached immediately after the booking below. */
      const comments = String(b.comments ?? "").trim().slice(0, 180);
      const allowOpen = String(b.allow_open ?? "").trim().toLowerCase() === "yes" ? "Yes" : "No";

      /* TEST MODE. "test": true runs every check above -- required fields, COD
         sanity, and the same fee quote a real booking uses -- then returns the
         shape a real booking returns, without writing a parcel.

         There was no sandbox, so a developer wiring this up had to create real
         parcels to see a real response and then remember to cancel each one.
         Hayat Scents booked 13 live parcels on their first day; some of the
         early ones were almost certainly meant as tests. A merchant should be
         able to hammer this endpoint all afternoon without a rider being sent
         anywhere.

         The AWB is deliberately unmistakable -- TEST-xxxxxxxx, never an
         N-number -- so a test response cannot be filed as a real consignment,
         and tracking_url is null because there is nothing to track. */
      if (b.test === true || b.test === "true") {
        const quoted = await rpc("novax_quote_fee", {
          p_client_id: clientId,
          p_dest_city: destCity,
          p_weight: String(b.weight ?? "0.5 kg"),
        });
        let fee: number | null = null;
        if (quoted.ok && quoted.data != null) {
          const q = Array.isArray(quoted.data) ? quoted.data[0] : quoted.data;
          const n = Number(q && typeof q === "object" ? (q.fee ?? q.total ?? q.amount) : q);
          if (Number.isFinite(n)) fee = n;
        }
        const now = new Date().toISOString();
        return json({
          ok: true,
          test: true,
          note: "Validation passed. No parcel was created and nothing will be collected.",
          order: {
            awb: "TEST-" + crypto.randomUUID().slice(0, 8).toUpperCase(),
            status: "New booked",
            consignee: String(b.consignee).trim(),
            product_details: String(b.category ?? "").trim() || null,
            comments: comments || null,
            payment_mode: cod > 0 ? "COD" : "Non COD",
            allow_open: allowOpen,
            phone: String(b.phone).trim(),
            city: String(b.city).trim(),
            address: String(b.address).trim(),
            cod_amount: cod,
            delivery_fee: fee,
            exception: null,
            booked_at: now,
            delivered_at: null,
            last_update: now,
            tracking_url: null,
          },
        }, 200);
      }

      /* A retry after a lost response used to book the parcel again and send a
         second rider. An Idempotency-Key header -- or, without one, the
         merchant's order_id -- identifies the order, and a repeat within 24
         hours returns the parcel already booked. Send a distinct
         Idempotency-Key to deliberately book two parcels for one order. */
      const idemHeader = (req.headers.get("idempotency-key") || "").trim().slice(0, 150);
      const orderRef = String(b.order_id ?? "").trim();
      const idemKey = idemHeader ? `api:${idemHeader}` : (orderRef ? `order:${orderRef}` : "");
      /* Without pickup_city the parcel used to be recorded as collected in
         Karachi, so a Lahore merchant's parcels routed Karachi -> Lahore
         (3 Oct 2026). Default to the merchant's own pickup city, as the
         portal does. */
      let pickupCity = String(b.pickup_city ?? "").trim();
      if (!pickupCity) {
        const cl = await table(`clients?id=eq.${clientId}&select=meta&limit=1`);
        pickupCity = String((Array.isArray(cl.data) && cl.data[0]?.meta?.pickupCity) || "Karachi");
      }
      const bookStartedAt = Date.now();
      const booked = await rpc("nv_book_parcel_api_idem", {
        p_client_id: clientId,
        p_idem_key: idemKey,
        p_consignee: String(b.consignee).trim(),
        p_phone: String(b.phone).trim(),
        p_pickup_city: pickupCity,
        p_city: destCity,
        p_address: String(b.address).trim(),
        p_cod: cod,
        p_weight: String(b.weight ?? "0.5 kg"),
        p_service: String(b.service ?? "COD Standard"),
        p_category: String(b.category ?? ""),
        p_fragile: String(b.fragile ?? "No"),
        p_payment_mode: cod > 0 ? "COD" : "Non COD",
        p_order_id: String(b.order_id ?? ""),
        p_reference_no: String(b.reference ?? ""),
        p_source: "merchant_api",
        p_actor_role: "api",
      });
      if (!booked.ok) {
        return fail(400, "booking_failed",
          typeof booked.data?.message === "string" ? booked.data.message : "Could not book this parcel.");
      }
      let p = Array.isArray(booked.data) ? booked.data[0] : booked.data;
      if (p?.booked_at && bookStartedAt - new Date(p.booked_at).getTime() > 5000) {
        return json({
          ok: true, idempotent_replay: true, order: parcelOut(p),
          note: "This order was already booked, so no second parcel was created.",
        }, 200);
      }

      /* Packing comments and allow-to-open. nv_book_parcel_core has no
         parameter for either, so they are set immediately afterwards through a
         function that touches meta only — it cannot trip the money-freeze or
         contact-protection triggers, and it writes no edit-history entry
         because this is still part of creating the parcel.

         If this fails the parcel is already booked and a rider is already
         coming, so the booking is NOT failed. The merchant is told plainly in
         the response instead of finding out at the packing bench. */
      let extrasWarning: string | null = null;
      if (comments || b.allow_open !== undefined) {
        const extras = await rpc("nv_set_parcel_extras_core", {
          p_client_id: clientId,
          p_awb: p?.awb,
          p_comments: comments || null,
          p_allow_open: b.allow_open !== undefined ? allowOpen : null,
        });
        if (!extras.ok) {
          extrasWarning = "The parcel was booked, but the comments/allow_open could not be saved. " +
                          "Re-send them with PATCH /orders/" + (p?.awb ?? "") + ".";
        } else {
          const meta = Object.assign({}, p?.meta || {});
          if (comments) meta.comments = comments;
          if (b.allow_open !== undefined) meta.allowOpen = allowOpen;
          p = Object.assign({}, p, { meta });
        }
      }

      const out: Record<string, unknown> = { ok: true, order: parcelOut(p) };
      if (extrasWarning) out.warning = extrasWarning;
      return json(out, 201);
    }

    /* PATCH /orders/:awb — edit a parcel that has not moved yet.
       Merchants asked for this because an order can change between the customer
       placing it and the rider arriving: a corrected phone number, a different
       address, a packing note added late.

       True PATCH semantics: send only what changes. Everything omitted is read
       from the parcel and sent back unchanged, because the underlying function
       takes a full row.

       The guards live in nv_edit_parcel_core, not here — status must still be
       "New booked", the parcel must not be invoiced, and no rider may be
       assigned. Those are the same three conditions the portal's Edit button
       enforces, so the API cannot do something the portal would refuse. */
    if (path.startsWith("/orders/") && (req.method === "PATCH" || req.method === "PUT")) {
      const awb = decodeURIComponent(path.slice("/orders/".length)).trim();
      if (!awb) return fail(400, "missing_awb", "Use PATCH /orders/{awb}.");
      const b = (body ?? {}) as any;
      if (!body || typeof body !== "object") {
        return fail(400, "invalid_json", "Body must be JSON with the fields you want to change.");
      }

      const cur = await table(`parcels?awb=eq.${encodeURIComponent(awb)}&client_id=eq.${clientId}&limit=1`);
      const row = Array.isArray(cur.data) ? cur.data[0] : null;
      if (!cur.ok || !row) {
        return fail(404, "order_not_found", `No order ${awb} on your account.`);
      }
      const meta = row.meta || {};

      const nextCod = b.cod_amount !== undefined ? Number(b.cod_amount) : Number(row.cod_amount || 0);
      if (!isFinite(nextCod) || nextCod < 0) {
        return fail(422, "invalid_cod_amount", "cod_amount must be 0 or more.");
      }
      const nextRaw = String(b.city ?? row.city ?? "").trim();
      const nextCity = stationName(nextRaw);
      if (!nextCity) {
        return fail(422, "city_not_served",
          `We do not deliver to "${nextRaw}" yet. NovaX currently serves ${STATIONS_SENTENCE}.`);
      }
      const rawMode2 = String(b.payment_mode ?? "").trim().toLowerCase();
      if (rawMode2 && PREPAID_RE.test(rawMode2) && nextCod > 0) {
        return fail(422, "prepaid_with_cod",
          `A prepaid order cannot have a cod_amount. Set "cod_amount": 0, or leave payment_mode as "COD". Nothing was changed.`);
      }

      const edited = await rpc("nv_edit_parcel_core_v2", {
        p_client_id: clientId,
        p_awb: awb,
        p_consignee: String(b.consignee ?? row.consignee ?? "").trim(),
        p_phone: String(b.phone ?? row.phone ?? "").trim(),
        p_address: String(b.address ?? row.address ?? "").trim(),
        p_city: nextCity,
        p_cod: nextCod,
        p_weight: String(b.weight ?? meta.weight ?? "0.5 kg"),
        p_category: String(b.category ?? b.product_details ?? meta.category ?? ""),
        p_fragile: String(b.fragile ?? meta.fragile ?? "No"),
        p_service: String(b.service ?? meta.service ?? "COD Standard"),
        p_payment_mode: String(b.payment_mode ?? meta.paymentMode ?? ""),
        p_allow_open: String(b.allow_open ?? meta.allowOpen ?? "No"),
        p_order_id: String(b.order_id ?? meta.orderId ?? ""),
        p_comments: b.comments !== undefined ? String(b.comments).slice(0, 180) : null,
        p_actor: "api",
        /* What this handler just read. If the parcel changed between that
           read and this write, the edit is refused rather than restoring
           fields the caller never meant to send. */
        p_expected: {
          consignee: row.consignee ?? "", phone: row.phone ?? "", address: row.address ?? "",
          city: row.city ?? "", cod: Number(row.cod_amount || 0),
        },
      });
      if (!edited.ok) {
        const msg = typeof edited.data?.message === "string" ? edited.data.message : "Could not edit this order.";
        /* The function's own refusals are the merchant's fault to fix, not a
           server fault — surface them as 422 with the exact reason. */
        return fail(422, "edit_refused", msg);
      }

      const after = await table(`parcels?awb=eq.${encodeURIComponent(awb)}&client_id=eq.${clientId}&limit=1`);
      const arow = Array.isArray(after.data) ? after.data[0] : null;
      return json({ ok: true, order: arow ? parcelOut(arow) : { awb } }, 200);
    }

    if (path === "/orders" && req.method === "GET") {
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 200);
      const status = url.searchParams.get("status");
      let q = `parcels?client_id=eq.${clientId}&order=booked_at.desc&limit=${limit}&select=${PARCEL_COLS}`;
      if (status) q += `&status=eq.${encodeURIComponent(status)}`;
      const r = await table(q);
      if (!r.ok) return fail(502, "upstream_error");
      return json({ ok: true, count: r.data.length, orders: r.data.map((p: any) => parcelOut(slimMeta(p))) });
    }

    const one = path.match(/^\/orders\/([^/]+)$/);
    if (one && req.method === "GET") {
      const awb = decodeURIComponent(one[1]).toUpperCase();
      const r = await table(`parcels?client_id=eq.${clientId}&awb=eq.${encodeURIComponent(awb)}&limit=1&select=${PARCEL_COLS}`);
      if (!r.ok) return fail(502, "upstream_error", "Try again in a minute.");
      const p = slimMeta(r.data?.[0]);
      if (!p) {
        /* 1 Oct 2026: one integration asked for a parcel NovaX had deleted 672
           times in a week -- a 404 reads as "not there yet, ask again". A
           parcel deleted by NovaX answers 410 Gone: it will never come back. */
        const d = await table(`parcel_admin_audit?client_id=eq.${clientId}&awb=eq.${encodeURIComponent(awb)}&action=eq.deleted&order=created_at.desc&limit=1&select=created_at`);
        const del = d.ok && d.data?.[0];
        if (del) return fail(410, "order_deleted", `${awb} was deleted by NovaX on ${String(del.created_at).slice(0, 10)}. Stop tracking it.`);
        return fail(404, "order_not_found", `No parcel ${awb} on this account.`);
      }
      const steps = (p.meta && p.meta.steps) || [];
      return json({ ok: true, order: { ...parcelOut(p), history: steps } });
    }

    const cancel = path.match(/^\/orders\/([^/]+)\/cancel$/);
    if (cancel && req.method === "POST") {
      const awb = decodeURIComponent(cancel[1]).toUpperCase();
      const r = await table(`parcels?client_id=eq.${clientId}&awb=eq.${encodeURIComponent(awb)}&limit=1`);
      const p = r.ok && r.data?.[0];
      if (!p) return fail(404, "order_not_found");
      if (p.status === "Cancelled by client") {
        return fail(409, "already_cancelled", `${awb} is already cancelled.`);
      }
      if (p.invoice_id) {
        return fail(409, "already_invoiced",
          "This parcel is on an invoice and cannot be cancelled through the API.");
      }
      if (p.status !== "New booked") {
        return fail(409, "already_collected",
          `This parcel is "${p.status}". Only a parcel still at "New booked" can be cancelled through the API.`);
      }
      const upd = await fetch(
        `${SB_URL}/rest/v1/parcels?id=eq.${p.id}`,
        { method: "PATCH",
          headers: { "content-type": "application/json", apikey: SB_KEY,
                     authorization: `Bearer ${SB_KEY}`, prefer: "return=representation" },
          /* "Cancelled by client" is the only cancel the status-transition
           trigger accepts -- an invented label like "Cancelled by merchant"
           is refused outright, which is what the first end-to-end run hit. */
        body: JSON.stringify({ status: "Cancelled by client" }) });
      if (!upd.ok) return fail(400, "cancel_failed", await upd.text());
      return json({ ok: true, awb, status: "Cancelled by client" });
    }

    // ------------------------------------------------------------ invoices --
    if (path === "/invoices" && req.method === "GET") {
      const r = await table(`invoices?client_id=eq.${clientId}&order=created_at.desc&limit=100`);
      if (!r.ok) return fail(502, "upstream_error");
      return json({ ok: true, count: r.data.length, invoices: r.data.map((i: any) => ({
        invoice: i.code, status: i.status,
        parcels: i.parcel_refs || [],
        cod_collected: Number(i.cod_total || 0),
        delivery_charges: Number(i.fee_total || 0),
        paid_to_you: Number(i.net_payable || 0),
        you_owe_novax: Number(i.due_to_novax || 0),
        created_at: i.created_at,
      })) });
    }

    // -------------------------------------------------------------- wallet --
    if (path === "/wallet" && req.method === "GET") {
      const c = await table(`clients?id=eq.${clientId}&select=wallet_balance,name&limit=1`);
      const bal = Number(c.data?.[0]?.wallet_balance || 0);
      const d = await table(
        `parcels?client_id=eq.${clientId}&status=eq.Delivered&invoice_id=is.null&select=cod_amount`);
      const inflight = (d.data || []).reduce((s: number, p: any) => s + Number(p.cod_amount || 0), 0);
      return json({ ok: true, currency: "PKR", balance: bal,
                    delivered_not_yet_invoiced: inflight });
    }

    // --------------------------------------------------------------- rates --
    /* GET /rates — the delivery charge for this account, for a city and/or a
       weight, so a store can show the exact charge at checkout before booking.
       9 Dec 2026, GW Gardens (plants and pots of many weights) asked for it.
       Before this the only way to price was POST /orders with "test": true.
       Every number comes from novax_quote_fee, the same function a real
       booking is priced by, so a checkout quote and the booked fee cannot
       disagree. Weight is billed in whole kg, rounded up (1.4 kg -> 2 kg). */
    if (path === "/rates" && req.method === "GET") {
      const rawCity = (url.searchParams.get("city") ?? "").trim();
      const rawWeight = (url.searchParams.get("weight") ?? "").trim();
      let weightKg: number | null = null;
      if (rawWeight) {
        const m = rawWeight.toLowerCase().replace(",", ".").match(/^(\d+(?:\.\d+)?)\s*(kg|g)?$/);
        const n = m ? Number(m[1]) / (m[2] === "g" ? 1000 : 1) : NaN;
        if (!Number.isFinite(n) || n <= 0 || n > 1000) {
          return fail(422, "invalid_weight",
            `weight must be a number of kg above 0 and up to 1000, e.g. weight=1.4 (or 1400g). Received ${JSON.stringify(rawWeight)}.`);
        }
        weightKg = Math.round(n * 1000) / 1000;
      }
      let cities: string[];
      if (rawCity) {
        const c = stationName(rawCity);
        if (!c) {
          return fail(422, "city_not_served",
            `We do not deliver to "${rawCity}" yet. NovaX currently serves ${STATIONS_SENTENCE}.`);
        }
        cities = [c];
      } else {
        cities = ["Karachi", "Lahore"];   // one city per zone: Karachi, and every other city
      }
      const quote = async (city: string, w: string) => {
        const q = await rpc("novax_quote_fee", { p_client_id: clientId, p_dest_city: city, p_weight: w });
        const d = q.ok ? (Array.isArray(q.data) ? q.data[0] : q.data) : null;
        if (!d || typeof d !== "object" || !Number.isFinite(Number(d.fee))) throw new Error("quote_failed");
        return d;
      };
      const SLABS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 50, 100];
      const zones: any[] = [];
      for (const city of cities) {
        const [one, two] = await Promise.all([quote(city, "1 kg"), quote(city, "2 kg")]);
        const firstKg = Number(one.fee);
        const perKg = Number(two.fee) - firstKg;
        const z: any = {
          applies_to: rawCity ? city : (city === "Karachi" ? "Karachi" : "Every other NovaX city"),
          first_kg: firstKg,
          each_additional_kg: perKg,
          slabs: SLABS.map((kg) => ({ kg, charge: firstKg + perKg * (kg - 1) })),
        };
        if (weightKg !== null) {
          const q = await quote(city, `${weightKg} kg`);
          const billable = 1 + Number(q.extra_kg || 0);
          z.quote = {
            city,
            weight_kg: weightKg,
            billable_kg: billable,
            charge: Number(q.fee),
            breakdown: `Rs ${firstKg} first kg + ${billable - 1} x Rs ${perKg}`,
          };
        }
        zones.push(z);
      }
      const out: any = {
        ok: true,
        currency: "PKR",
        rounding: "Weight is billed in whole kg, rounded up: 1.4 kg and 1.6 kg are both charged as 2 kg.",
        formula: "charge = first_kg + each_additional_kg x (billable_kg - 1), where billable_kg = weight rounded up to a whole kg (minimum 1)",
      };
      if (rawCity) {
        Object.assign(out, { city: cities[0], first_kg: zones[0].first_kg, each_additional_kg: zones[0].each_additional_kg, slabs: zones[0].slabs });
        if (zones[0].quote) out.quote = zones[0].quote;
      } else {
        out.zones = zones.map(({ quote: _q, ...z }) => z);
        if (weightKg !== null) out.quotes = zones.map((z) => ({ ...z.quote, city: z.applies_to }));
        out.cities = STATIONS_SENTENCE;
      }
      return json(out);
    }
    // -------------------------------------------------------- webhook test --
    /* A merchant wiring up their receiver has to see every status arrive
       before a real parcel depends on it, and a booking with "test": true
       creates no parcel, so nothing was ever sent. This queues sample events
       to the address they registered. They take the same road as real ones
       (same queue, signature, headers and retries) and are marked
       "test": true with a TEST- tracking number, which no real parcel has. */
    if (path === "/webhook/test" && req.method === "POST") {
      const wanted = (body as any)?.status;
      const res = await rpc("nv_api_webhook_test", {
        p_key_id: acct.key_id, p_status: wanted == null ? null : String(wanted),
      });
      const t = Array.isArray(res.data) ? res.data[0] : res.data;
      if (!res.ok || !t) return fail(502, "upstream_error", "Could not queue the test. Try again in a moment.");
      if (t.ok === false) {
        if (t.error === "no_webhook_url") {
          return fail(409, "no_webhook_url", 'Register your address first: PUT /webhook {"url":"https://..."}');
        }
        if (t.error === "unknown_status") {
          return json({ ok: false, error: "unknown_status",
            hint: "Send one of the values in `valid`, or leave `status` out to receive one of each.",
            valid: t.valid }, 422);
        }
        if (t.error === "test_limit") {
          return fail(429, "test_limit", `Test events are limited to ${t.limit_per_hour} an hour. Try again later.`);
        }
        return fail(400, String(t.error || "not_queued"));
      }
      return json({
        ok: true,
        queued: t.queued,
        awb: t.awb,
        statuses: t.statuses,
        webhook: t.webhook,
        delivery: "Sent within about a minute, signed and retried exactly like a real event.",
        note: 'Each event carries "test": true and this TEST- tracking number. Several sent together can arrive in any order; sort by occurred_at.',
      }, 202);
    }

    // ------------------------------------------------------------- webhook --
    if (path === "/webhook" && (req.method === "PUT" || req.method === "POST")) {
      const b = body as any;
      const target = String(b?.url ?? "").trim();
      if (target && !/^https:\/\//i.test(target)) {
        return fail(422, "invalid_webhook_url", "Must start with https://");
      }
      /* Same rule the database enforces, answered here with a reason instead
         of a bare webhook_not_saved. */
      if (target) {
        /* The shared checker, including where the name actually resolves
           (2 Oct 2026), so a refused address is refused when it is saved, not
           silently at delivery time. */
        const why = await unsafeDestination(target);
        if (why) {
          return fail(422, "invalid_webhook_url",
            `Use a public https address on port 443. Private, local and IP-address destinations are not allowed (${why}).`);
        }
      }
      const res = await rpc("nv_api_set_webhook_v2", {
        p_key_id: acct.key_id, p_url: target, p_rotate: b?.rotate_secret === true,
      });
      const row = Array.isArray(res.data) ? res.data[0] : res.data;
      if (!res.ok || (target && !row?.url)) return fail(400, "webhook_not_saved");
      if (!target) return json({ ok: true, webhook: null, delivery: "disabled" });
      return json({
        ok: true,
        webhook: row.url,
        delivery: "active",
        signing_secret: row.secret,
        verify: {
          how: "HMAC-SHA256 over `${X-NovaX-Timestamp}.${raw request body}`, hex encoded.",
          header: "X-NovaX-Signature: sha256=<hex>",
          note: "Compare with a constant-time equality check, and reject anything whose X-NovaX-Timestamp is more than 5 minutes old.",
        },
        retries: "6 attempts over ~9 hours (1m, 5m, 30m, 2h, 6h) on any non-2xx or timeout. Reply 2xx quickly; do your own work after.",
        redelivery: "Retries repeat the same X-NovaX-Delivery id, so treat that id as an idempotency key.",
      });
    }

    return fail(404, "unknown_endpoint",
      "Valid: POST /orders · GET /orders · GET /orders/:awb · POST /orders/:awb/cancel · GET /invoices · GET /wallet · GET /rates · PUT /webhook · POST /webhook/test · GET /ping");
    })();
    return logResult(out);
  } catch (e) {
    const r = fail(500, "server_error", String((e as Error)?.message ?? e));
    return logResult(r, "server_error");
  }
});
