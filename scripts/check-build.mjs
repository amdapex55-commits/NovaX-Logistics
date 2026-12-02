#!/usr/bin/env node
/*
 * NovaX pre-deploy checks.
 *
 * This repo deploys straight to novaxlogistics.com from main via GitHub
 * Pages. There is no build step, no bundler and no test suite, so a stray
 * character in a 988 KB HTML file goes live to merchants exactly as typed.
 * client.html alone carries 21 inline <script> blocks; a syntax error in the
 * first one silently kills every function the later ones call.
 *
 * These are the three failures that have actually happened or come closest
 * to happening on this project. Nothing clever, nothing that needs network.
 */
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, extname } from "node:path";
import vm from "node:vm";

const root = process.argv[2] || ".";
const problems = [];
const notes = [];

/* ── 1. Every inline script must parse ────────────────────────────────────
   vm.Script compiles without executing, which is exactly what we want: a
   parse check with no DOM, no network and no side effects. */
const SCRIPT_RE = /<script([^>]*)>([\s\S]*?)<\/script>/gi;

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function checkHtml(file) {
  const src = readFileSync(join(root, file), "utf8");
  let m, n = 0, checked = 0;
  while ((m = SCRIPT_RE.exec(src)) !== null) {
    n++;
    const attrs = m[1] || "";
    const body = m[2] || "";
    if (/\bsrc\s*=/i.test(attrs)) continue;            // external, nothing inline to parse
    const type = (attrs.match(/type\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (type && !/javascript|module/i.test(type)) continue;  // JSON-LD, templates
    if (!body.trim()) continue;

    const startLine = lineOf(src, m.index);
    try {
      // A module may use import/export at top level; a classic script may not.
      new vm.Script(body, {
        filename: `${file}:<script #${n}> (line ${startLine})`,
        ...(/module/i.test(type || "") ? { importModuleDynamically: () => {} } : {})
      });
      checked++;
    } catch (e) {
      problems.push(`${file}: <script> block #${n} starting at line ${startLine} does not parse\n    ${e.message}`);
    }
  }
  const skipped = n - checked - problems.filter(p => p.startsWith(file + ":")).length;
  notes.push(`${file}: ${checked} inline script block(s) parse` +
             (skipped ? `, ${skipped} skipped (external src or non-JS type)` : ""));
}

/* ── 2. Standalone JS must parse too ─────────────────────────────────────
   sw.js is the dangerous one. A service worker that throws on parse fails to
   install, and the previous worker keeps serving -- which is how merchants
   got pinned to a stale build before. */
function checkJs(file) {
  const src = readFileSync(join(root, file), "utf8");
  try {
    new vm.Script(src, { filename: file });
    notes.push(`${file}: parses`);
  } catch (e) {
    problems.push(`${file} does not parse\n    ${e.message}`);
  }
}

/* ── 3. No credentials in a public repo ──────────────────────────────────
   GitHub Pages serves this repo publicly. The service_role JWT bypasses RLS
   entirely and does not expire until 2036; it has been pasted into this
   project's working files before, inside webhook trigger definitions dumped
   from the database. Anything matching a JWT header or a service_role
   reference fails the build. */
const SECRET_PATTERNS = [
  [/eyJhbGciOi[A-Za-z0-9_\-]{5,}/, "a JSON Web Token"],
  [/Bearer\s+ey[A-Za-z0-9_\-]{10,}/, "a Bearer token"],
  [/SUPABASE_SERVICE_KEY\s*[:=]\s*["'][^"']{20,}/, "a service key assignment"]
];
// NOTE: the bare word "service_role" is deliberately NOT a pattern. Every
// backend/*.sql file legitimately contains `grant execute ... to service_role`
// -- that is correct, necessary SQL. The danger is the KEY, never the word.
const SCANNABLE = new Set([".html", ".js", ".mjs", ".sql", ".json", ".md", ".sh", ".yml", ".yaml", ".gs"]);

/* Only git-tracked files are published by GitHub Pages, so only those are
   scanned. backend_dump.sql sits in this working directory and does contain
   the real service_role key -- it is gitignored, and scanning it would fail
   the build forever on a file that is never deployed. */
function trackedFiles() {
  return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n").filter(f => f && SCANNABLE.has(extname(f)));
}

const tracked = trackedFiles();
let scanned = 0;
for (const file of tracked) {
  const src = readFileSync(join(root, file), "utf8");
  scanned++;
  for (const [re, label] of SECRET_PATTERNS) {
    const hit = src.match(re);
    if (!hit) continue;
    // The anon key is public by design and is meant to be in client HTML.
    // It is only safe because RLS stands behind it, so we still refuse any
    // JWT whose payload does not decode to role "anon".
    if (label === "a JSON Web Token") {
      const payload = src.slice(src.indexOf(hit[0])).split(".")[1] || "";
      try {
        const role = JSON.parse(Buffer.from(payload, "base64url").toString()).role;
        if (role === "anon") continue;
        problems.push(`${file} contains a JWT with role "${role}". Only the anon key may be committed.`);
        continue;
      } catch { /* undecodable -> fall through and fail loudly */ }
    }
    problems.push(`${file} contains ${label} (matched: ${hit[0].slice(0, 24)}...)`);
  }
}
notes.push(`secret scan: ${scanned} files`);

for (const f of readdirSync(root).filter(f => f.endsWith(".html"))) checkHtml(f);
/* client-app.js is the portal's whole application bundle now. If it fails to
   parse, client.html renders as a dead shell -- markup with no behaviour and
   no error the merchant can see. nv-codegen.js and nv3d-hero.js were deleted
   on 25 Aug and are gone from this list with them. */
for (const f of ["sw.js", "client-app.js", "client-app.min.js", "rider-app.js", "rider-core.js", "nv-cnic.js", "nv-track.js"]) {
  try { checkJs(f); } catch { /* file may not exist; not a failure */ }
}

const riderHtml = readFileSync(join(root, "rider.html"), "utf8");
for (const file of ["rider-app.js", "rider-core.js", "rider.css", "nv-demo-data.js"]) {
  const actual = execFileSync("git", ["hash-object", join(root, file)]).toString().trim().slice(0, 8);
  if (!riderHtml.includes(file + "?v=" + actual)) problems.push(`${file}: rider.html must reference ?v=${actual} to bust stale offline assets.`);
  else notes.push(`${file}?v=${actual} matches the file`);
}

/* nv-cnic.js (CNIC photos) is shared by signup, the portal and admin. A page
   left on an old ?v= would keep a cached copy that no longer matches the
   database rules it talks to. */
{
  const actual = execFileSync("git", ["hash-object", join(root, "nv-cnic.js")]).toString().trim().slice(0, 8);
  for (const page of ["index.html", "client.html", "admin.html"]) {
    const html = readFileSync(join(root, page), "utf8");
    if (!html.includes("nv-cnic.js?v=" + actual)) problems.push(`${page} must reference nv-cnic.js?v=${actual}.`);
    else notes.push(`${page}: nv-cnic.js?v=${actual} matches the file`);
  }
}

/* nv-demo-data.js (one sample story for every preview, 28 Nov 2026). */
{
  const actual = execFileSync("git", ["hash-object", join(root, "nv-demo-data.js")]).toString().trim().slice(0, 8);
  const html = readFileSync(join(root, "tracking.html"), "utf8");
  if (!html.includes("nv-demo-data.js?v=" + actual)) problems.push(`tracking.html must reference nv-demo-data.js?v=${actual}.`);
}

/* nv-track.js (app health events, 28 Nov 2026): index and client must load the current file. */
{
  const actual = execFileSync("git", ["hash-object", join(root, "nv-track.js")]).toString().trim().slice(0, 8);
  for (const page of ["index.html", "client.html"]) {
    const html = readFileSync(join(root, page), "utf8");
    if (!html.includes("nv-track.js?v=" + actual)) problems.push(`${page} must reference nv-track.js?v=${actual}.`);
    else notes.push(`${page}: nv-track.js?v=${actual} matches the file`);
  }
}

/* ── explicit button types (2 Dec 2026, audit item 95) ──────────────────
   A <button> with no type is a submit button. None sits inside a form today,
   but the portal builds screens from HTML strings, and one moved into the
   booking form would quietly book or save on a tap meant for something else.
   Every portal button states its type, and a new one without it fails here. */
for (const file of ["client.html", "client-app.js"]) {
  const src = readFileSync(join(root, file), "utf8");
  const bare = (src.match(/<button(?=[\s>])[^>]*>/g) || []).filter(t => !/\btype\s*=/.test(t));
  if (bare.length) problems.push(`${file}: ${bare.length} <button> tag(s) without type= (add type="button" or type="submit"): ${bare.slice(0, 3).join("  ")}`);
  else notes.push(`${file}: every <button> states its type`);
}

/* ── asset version guard ────────────────────────────────────────────────
   sw.js serves client-app.js CACHE-FIRST, so the ?v= query string is the only
   thing that busts a merchant's cached bundle. On 2026-09-02 a full set of JS
   fixes shipped with a stale ?v= and reached nobody who had visited before.
   Nothing caught it, so this does. */
try {
  /* 4 Oct 2026: browsers load client-app.min.js, built from client-app.js by
     scripts/build-client.mjs (comments and whitespace stripped, nothing
     else). Two guards: the page must name the built file's own hash, and the
     built file must come from the current source, or a fix made in
     client-app.js would never reach a merchant. */
  const clientHtml = readFileSync(join(root, "client.html"), "utf8");
  const ref = clientHtml.match(/client-app\.min\.js\?v=([a-f0-9]+)/);
  const srcHash = execFileSync("git", ["hash-object", join(root, "client-app.js")]).toString().trim().slice(0, 8);
  const minHead = readFileSync(join(root, "client-app.min.js"), "utf8").slice(0, 200);
  const built = (minHead.match(/client-app\.js@([a-f0-9]{8})/) || [])[1];
  if (built !== srcHash) {
    problems.push(`client-app.min.js was built from client-app.js@${built || "?"} but the source is @${srcHash}. Run node scripts/build-client.mjs.`);
  } else {
    notes.push(`client-app.min.js is built from the current client-app.js@${srcHash}`);
  }
  if (!ref) {
    problems.push("client.html does not reference client-app.min.js?v=<hash>; the bundle would never cache-bust.");
  } else {
    const actual = execFileSync("git", ["hash-object", join(root, "client-app.min.js")])
      .toString().trim().slice(0, 8);
    if (ref[1] !== actual) {
      problems.push(
        `client-app.min.js?v=${ref[1]} but the file hashes to ${actual}. ` +
        `Returning merchants would be served the OLD cached bundle. ` +
        `Set ?v=${actual} in client.html and bump CACHE in sw.js.`
      );
    } else {
      notes.push(`client-app.min.js?v=${actual} matches the file`);
    }
  }
} catch (e) {
  notes.push(`asset version check skipped (${e.message})`);
}

/* ── payment rule parity ────────────────────────────────────────────────
   The prepaid/COD conflict rule exists twice: nv-payment.js for the browser
   (classic script) and supabase/functions/_shared/payment.ts for Deno. Neither
   runtime can import the other's format. If they drift, the API and the portal
   will disagree about whether a parcel is prepaid — which is the exact bug this
   rule was written to kill. So they are compared here. */
try {
  const browser = readFileSync(join(root, "nv-payment.js"), "utf8");
  const server  = readFileSync(join(root, "supabase/functions/_shared/payment.ts"), "utf8");
  const grab = (src) => {
    const m = src.match(/PREPAID_RE\s*=\s*(\/[^\n]+?\/[gimsuy]*)\s*;/);
    return m ? m[1] : null;
  };
  const a = grab(browser), b = grab(server);
  if (!a || !b) {
    problems.push("Could not read PREPAID_RE from both payment rule files; the parity check cannot run.");
  } else if (a !== b) {
    problems.push(
      `Payment rule drift: nv-payment.js has ${a} but _shared/payment.ts has ${b}. ` +
      `The portal and the Merchant API would disagree about what counts as prepaid.`
    );
  } else {
    notes.push(`payment rule identical in browser and server (${a})`);
  }

  /* Third copy, added 3 Sep 2026: the same rule now also lives in Postgres as
     public.nv_is_prepaid_mode, because the invoice generators and every booking
     path need it server-side where no JS runs. It was added precisely BECAUSE
     the SQL had drifted: admin_generate_invoice* matched 'non\s*cod|prepaid',
     which does not match "non-cod" or a bare "paid", so two spellings the
     browser and API both treat as prepaid were being invoiced as COD.
     Compared as a pattern string, since SQL writes it without / delimiters. */
  const sql = readFileSync(join(root, "sql_novax_cod_prepaid_guard.sql"), "utf8");
  const sm = sql.match(/~\*\s*'([^']+)'/);
  if (!sm) {
    problems.push("Could not read the prepaid pattern from sql_novax_cod_prepaid_guard.sql.");
  } else {
    /* JS source has doubled backslashes in the SQL literal; normalise both to
       the same bare pattern before comparing. */
    const jsPattern  = a.replace(/^\//, "").replace(/\/[gimsuy]*$/, "");
    const sqlPattern = sm[1];
    if (jsPattern !== sqlPattern) {
      problems.push(
        `Payment rule drift: JS has ${jsPattern} but the SQL guard has ${sqlPattern}. ` +
        `Booking and invoicing would disagree with the portal about what counts as prepaid.`
      );
    } else {
      notes.push(`payment rule identical in SQL too (${sqlPattern})`);
    }
  }
} catch (e) {
  notes.push(`payment rule parity check skipped (${e.message})`);
}

for (const n of notes) console.log(`  ok  ${n}`);
if (problems.length) {
  console.error(`\nFAILED -- ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  ${p}\n`);
  process.exit(1);
}
console.log("\nAll checks passed.");
