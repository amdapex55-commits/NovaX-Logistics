#!/usr/bin/env node
/*
 * Production schema snapshot and drift report (2 Dec 2026, audit items 89-90).
 *
 *   node scripts/export-backend.mjs          rewrite backend/live/ from production
 *   node scripts/export-backend.mjs --check  compare production with backend/live/,
 *                                            print what differs, exit 1 on drift
 *
 * backend/live/ is generated, sorted and redacted, so a diff of it is a diff
 * of the database: every public function, RLS policy and flag, trigger
 * (public, auth and storage tables, own functions only), table column,
 * constraint, index, view, anon/authenticated grant and cron job.
 *
 * Read-only: it runs SELECTs against production and never writes there.
 * Needs psql and ~/.pgpass (the same login the backups use). The repo is
 * public, so tokens and keys are masked and the export refuses to write if
 * anything key-shaped survives the masking.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "backend", "live");
const CHECK = process.argv.includes("--check");
const env = { ...process.env, PGPASSFILE: process.env.PGPASSFILE || path.join(process.env.HOME, ".pgpass") };
const PG = ["-h", "aws-1-ap-southeast-2.pooler.supabase.com", "-p", "5432", "-U", "postgres.rhzunbzbdzicajqtohwp", "-d", "postgres", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"];

function q(sql) {
  return execFileSync("psql", [...PG, "-c", "set statement_timeout = '60s'; set default_transaction_read_only = on;", "-c", sql],
    { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).replace(/\s+$/, "") + "\n";
}

/* Each section: one row per object, ordered, separated by a blank line. */
const NOT_EXT = `not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`;
const SECTIONS = {
  "functions.sql": `
    select string_agg(pg_get_functiondef(p.oid) || ';', E'\\n\\n' order by p.proname, pg_get_function_identity_arguments(p.oid))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind in ('f','p') and ${NOT_EXT}`,

  "policies.sql": `
    select string_agg(l, E'\\n' order by k) from (
      select 'a' || c.relname as k,
             format('-- %s: row level security %s%s', c.relname,
                    case when c.relrowsecurity then 'ON' else 'OFF' end,
                    case when c.relforcerowsecurity then ', FORCED' else '' end) as l
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r','p')
      union all
      select 'b' || schemaname || tablename || policyname,
             format(E'create policy %I on %I.%I as %s for %s to %s%s%s;', policyname, schemaname, tablename,
                    permissive, cmd, array_to_string(roles, ', '),
                    coalesce(E'\\n  using (' || qual || ')', ''), coalesce(E'\\n  with check (' || with_check || ')', ''))
      from pg_policies where schemaname in ('public','storage')
    ) s`,

  "triggers.sql": `
    select string_agg(pg_get_triggerdef(t.oid) || ';', E'\\n' order by tn.nspname, c.relname, t.tgname)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace tn on tn.oid = c.relnamespace
    join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
    where not t.tgisinternal and tn.nspname in ('public','auth','storage')
      and (pn.nspname = 'public' or tn.nspname = 'public')`,

  "tables.sql": `
    select string_agg(l, E'\\n' order by k) from (
      select table_name || ' 1 ' || lpad(ordinal_position::text, 4, '0') as k,
             format('%s.%s %s%s%s', table_name, column_name,
                    case when data_type = 'USER-DEFINED' then udt_name when data_type = 'ARRAY' then udt_name else data_type end,
                    case when is_nullable = 'NO' then ' not null' else '' end,
                    coalesce(' default ' || column_default, '')) as l
      from information_schema.columns where table_schema = 'public'
      union all
      select c.relname || ' 2 ' || con.conname,
             format('%s constraint %s %s', c.relname, con.conname, pg_get_constraintdef(con.oid))
      from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
      union all
      select tablename || ' 3 ' || indexname, indexdef || ';'
      from pg_indexes where schemaname = 'public'
    ) s`,

  "views.sql": `
    select coalesce(string_agg(format(E'create or replace view %I as\\n%s', viewname, definition), E'\\n\\n' order by viewname), '-- none')
    from pg_views where schemaname = 'public'`,

  "grants.sql": `
    select string_agg(l, E'\\n' order by k) from (
      select 'f' || p.proname || pg_get_function_identity_arguments(p.oid) as k,
             format('function %s(%s): anon %s, authenticated %s', p.proname, pg_get_function_identity_arguments(p.oid),
                    case when has_function_privilege('anon', p.oid, 'execute') then 'EXECUTE' else '-' end,
                    case when has_function_privilege('authenticated', p.oid, 'execute') then 'EXECUTE' else '-' end) as l
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind in ('f','p') and ${NOT_EXT}
      union all
      select 't' || c.relname || r.rolname,
             format('table %s: %s %s', c.relname, r.rolname, coalesce(nullif(concat_ws(',',
               case when has_table_privilege(r.oid, c.oid, 'select') then 'select' end,
               case when has_table_privilege(r.oid, c.oid, 'insert') then 'insert' end,
               case when has_table_privilege(r.oid, c.oid, 'update') then 'update' end,
               case when has_table_privilege(r.oid, c.oid, 'delete') then 'delete' end), ''), '-'))
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join (select oid, rolname from pg_roles where rolname in ('anon','authenticated')) r
      where n.nspname = 'public' and c.relkind in ('r','p','v','m')
    ) s`,

  "cron.sql": `
    select coalesce(string_agg(format(E'-- %s  [%s]%s\\n%s;', jobname, schedule, case when active then '' else '  INACTIVE' end, command),
                               E'\\n\\n' order by jobname), '-- none')
    from cron.job`
};

/* Masking. The first group are real secret shapes; the second are long opaque
   strings in a header or key position. Whatever matches is replaced, then the
   whole text is scanned again and the export stops if anything is left. */
const MASKS = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "<REDACTED-JWT>"],
  [/(Bearer\s+)[A-Za-z0-9._~+\/=-]{16,}/gi, "$1<REDACTED>"],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}/g, "<REDACTED-KEY>"],
  [/\b(re|shpat|shpss|shpca|whsec|sbp|sb_secret|ghp|gho|xox[abp])_[A-Za-z0-9_-]{12,}/g, "<REDACTED-KEY>"],
  [/((?:api[_-]?key|apikey|secret|token|password)['"]?\s*(?:,|:|=>|=)\s*')[A-Za-z0-9._~+\/=-]{20,}(')/gi, "$1<REDACTED>$2"]
];
const LEFTOVER = [/eyJhbGciOi/, /Bearer\s+(?!<REDACTED)[A-Za-z0-9._-]{20,}/i, /\b(sk|rk)_live_/, /\b(shpat|shpss|whsec|sb_secret)_[A-Za-z0-9]/];

function mask(text) {
  let out = text;
  for (const [re, to] of MASKS) out = out.replace(re, to);
  return out;
}

function build() {
  const files = {};
  for (const [name, sql] of Object.entries(SECTIONS)) {
    const body = mask(q(sql));
    const bad = LEFTOVER.find(re => re.test(body));
    if (bad) { console.error(`REFUSING: ${name} still matches ${bad} after masking.`); process.exit(2); }
    files[name] = `-- GENERATED by scripts/export-backend.mjs from production. Do not hand-edit.\n\n${body}`;
  }
  return files;
}

/* Split a section into named objects so the report says what changed, not
   which line. */
function objects(name, text) {
  const map = new Map();
  const body = text.replace(/^-- GENERATED[^\n]*\n\n/, "");
  const chunks = name === "functions.sql" || name === "views.sql" || name === "cron.sql"
    ? body.split(/\n\n(?=CREATE|create|-- )/)
    : name === "policies.sql" ? body.split(/\n(?=create policy|-- )/) : body.split("\n");
  for (const c of chunks) {
    if (!c.trim()) continue;
    let key = c;
    const fn = c.match(/^CREATE OR REPLACE (?:FUNCTION|PROCEDURE) public\.("?[\w]+"?\([^)]*\))/);
    if (fn) key = fn[1];
    else if (name === "views.sql") key = (c.match(/view (\S+)/) || [, c])[1];
    else if (name === "cron.sql") key = (c.match(/^-- (\S+)/) || [, c])[1];
    else if (name === "policies.sql") key = (c.match(/^(create policy \S+ on \S+|-- \S+)/) || [, c])[1];
    else if (name === "tables.sql") key = (c.match(/^(\S+ constraint \S+|\S+\.\S+|CREATE (?:UNIQUE )?INDEX \S+)/) || [, c])[1];
    else if (name === "grants.sql") key = c.startsWith("table ") ? c.split(" ").slice(0, 3).join(" ") : c.replace(/: anon .*$/, "");
    map.set(key, c);
  }
  return map;
}

const live = build();

if (!CHECK) {
  mkdirSync(OUT, { recursive: true });
  for (const [name, text] of Object.entries(live)) writeFileSync(path.join(OUT, name), text);
  const counts = Object.entries(live).map(([n, t]) => `${n.replace(".sql", "")} ${objects(n, t).size}`).join(", ");
  console.log(`backend/live/ written from production: ${counts}`);
  process.exit(0);
}

if (!existsSync(OUT) || !readdirSync(OUT).length) { console.error("backend/live/ is empty: run node scripts/export-backend.mjs first."); process.exit(2); }
let drift = 0;
for (const [name, text] of Object.entries(live)) {
  const file = path.join(OUT, name);
  const committed = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (committed === text) { console.log(`  same     ${name}`); continue; }
  const a = objects(name, committed), b = objects(name, text);
  const added = [...b.keys()].filter(k => !a.has(k));
  const removed = [...a.keys()].filter(k => !b.has(k));
  const changed = [...b.keys()].filter(k => a.has(k) && a.get(k) !== b.get(k));
  drift += added.length + removed.length + changed.length;
  console.log(`  DRIFT    ${name}: ${added.length} only in production, ${removed.length} only in the repo, ${changed.length} changed`);
  for (const [label, list] of [["+ prod", added], ["- repo", removed], ["~ diff", changed]])
    for (const k of list.slice(0, 25)) console.log(`      ${label}  ${k.split("\n")[0].slice(0, 150)}`);
}
if (drift) {
  console.log(`\n${drift} object(s) differ. If production is right, run node scripts/export-backend.mjs and commit backend/live/.`);
  process.exit(1);
}
console.log("\nProduction matches backend/live/.");
