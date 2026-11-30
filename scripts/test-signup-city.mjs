// 12 Oct 2026: a Korangi (Karachi) shop signed up with Lahore as its pickup
// city, and its first parcel waited three days in the Lahore rider's list.
// Sign-up now stops once when the address names another served city, and the
// rider app flags such a pickup. Reads the files only.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const core = readFileSync(new URL("../rider-core.js", import.meta.url), "utf8");
const portal = readFileSync(new URL("../client-app.js", import.meta.url), "utf8");
const ok = (m) => console.log("ok - " + m);

// 1. The sign-up form's reading of an address.
const src = /var NV_SIGNUP_CITY_MARKERS=\{[\s\S]*?\n\};\nfunction nvSignupCityFromAddress\(addr\)\{[\s\S]*?\n\}\n/.exec(html);
assert.ok(src, "sign-up has the address reader");
const looks = new Function(src[0] + "return nvSignupCityFromAddress;")();
{
  assert.equal(looks("Korangi Crossing, Allah Wala Town"), "Karachi");
  assert.equal(looks("Shop 4, Johar Town"), "Lahore");
  assert.equal(looks("Gulistan-e-Johar block 7"), "Karachi", "one word from Johar Town");
  assert.equal(looks("Satellite Town, Rawalpindi"), "Rawalpindi");
  assert.equal(looks("House F-10, street 4"), "", "a house number is not a sector");
  assert.equal(looks("Main market, shop 12"), "");
  assert.equal(looks(""), "");
  ok("sign-up: reads Korangi as Karachi, Johar Town as Lahore, and says nothing when no city is named");
}

// 2. It stops the first press and lets the second through.
{
  const at = html.indexOf("var looksCity=nvSignupCityFromAddress(address);");
  assert.ok(at > -1);
  const block = html.slice(at, html.indexOf("var cnicPick=", at));
  assert.ok(block.includes('if(city && looksCity && looksCity!==city && address.toLowerCase().indexOf(city.toLowerCase())<0){'), "only when the address names another city and not the chosen one");
  assert.ok(block.includes('if(window.__nvSignupCityAsked!==askedKey){') && block.includes("return;"), "asked once per city and address");
  assert.ok(block.includes('press the button again if "+city+" is right.'), "and says how to go on");
  assert.ok(at < html.indexOf("__nvSb.auth.signUp({"), "before the account is created");
  assert.ok(html.includes('id="merchantCityWarn" role="status" hidden') && html.includes('el.addEventListener("input",nvSignupCityCheck)'), "the hint under the address updates as they type");
  // replay the handler's decision
  const decide = (city, address, asked) => { const l = looks(address); return !!(city && l && l !== city && address.toLowerCase().indexOf(city.toLowerCase()) < 0 && asked !== city + "|" + address); };
  assert.equal(decide("Lahore", "Korangi Crossing, Allah Wala Town", ""), true, "the 8 Oct sign-up would have been stopped");
  assert.equal(decide("Lahore", "Korangi Crossing, Allah Wala Town", "Lahore|Korangi Crossing, Allah Wala Town"), false, "a second press goes ahead");
  assert.equal(decide("Karachi", "Korangi Crossing, Allah Wala Town", ""), false);
  assert.equal(decide("Lahore", "Clifton Colony, Lahore", ""), false, "an address that names the chosen city is trusted");
  assert.equal(decide("Lahore", "Main market, shop 12", ""), false);
  ok("sign-up: one stop with a plain message, never a dead end");
}

// 3. The rider app and sign-up use the portal's area names (sector codes left out on purpose).
{
  const names = (text, open) => { const m = new RegExp(open + "[\\s\\S]*?\\n\\s*\\};").exec(text)[0]; const out = {};
    for (const c of ["Karachi", "Lahore", "Islamabad", "Rawalpindi"]) out[c] = [...new RegExp(c + ":\\s*\\[([\\s\\S]*?)\\]").exec(m)[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]); return out; };
  const P = names(portal, "var NV_CITY_MARKERS_C = \\{"), S = names(html, "var NV_SIGNUP_CITY_MARKERS=\\{"), Rm = names(core, "var CITY_MARKERS = \\{");
  const noCodes = (l) => l.filter((x) => !/^[a-z]-\d+$/.test(x));
  for (const c of Object.keys(P)) { assert.deepEqual(S[c], noCodes(P[c]), "sign-up " + c); assert.deepEqual(Rm[c], noCodes(P[c]), "rider " + c); }
  ok("one list of area names in three places: portal booking form, sign-up, rider app");
  // New stations (17 Oct 2026) are delivery-only, so they are not in sign-up; portal and rider must still agree.
  const NEW = ["Faisalabad", "Multan", "Sahiwal", "Okara", "Chichawatni", "Harappa", "Yousuf Wala", "Adda Gamber"];
  const names2 = (text, open) => { const m = new RegExp(open + "[\\s\\S]*?\\n\\s*\\};").exec(text)[0]; const out = {};
    for (const c of NEW) { const k = c.includes(" ") ? '"' + c + '"' : c; const r = new RegExp(k + ":\\s*\\[([\\s\\S]*?)\\]").exec(m); out[c] = r ? [...r[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null; } return out; };
  const P2 = names2(portal, "var NV_CITY_MARKERS_C = \\{"), R2 = names2(core, "var CITY_MARKERS = \\{");
  for (const c of NEW) { assert.ok(P2[c] && P2[c].length, "portal knows " + c); assert.deepEqual(R2[c], P2[c], "rider " + c); }
  ok("the eight new stations: same area names in the portal and the rider app");
}
console.log("SIGN-UP CITY CHECKS PASSED");
const nvRead = new Function(/var NV_SIGNUP_CITY_MARKERS=\{[\s\S]*?\n\};\nfunction nvSignupCityFromAddress\(addr\)\{[\s\S]*?\n\}\n/.exec(html)[0] + "return nvSignupCityFromAddress;")();
// 4. 30 Nov 2026: pickup opened in Multan and Faisalabad (six cities) — the form, the
//    client check and the server's nv_signup_provision list must all offer them.
{
  for (const c of ["Multan", "Faisalabad"]) {
    assert.ok(html.includes('<option>' + c + '</option></select><p class="fld-hint">') || html.includes('<option>' + c + '</option><option>'), "sign-up offers " + c);
    assert.equal(nvRead(c + " Cantt, main road"), c, "the address reader knows " + c);
  }
  assert.ok(html.includes('var NV_PICKUP_CITIES=["Karachi","Lahore","Islamabad","Rawalpindi","Multan","Faisalabad"];'), "the submit check accepts the six cities");
  const sql = readFileSync(new URL("../sql_novax_pickup_six_cities_20261130.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("('Karachi','Lahore','Islamabad','Rawalpindi','Multan','Faisalabad')"), "the server list matches");
  ok("sign-up: Multan and Faisalabad are pickup cities in the form, the check and the server");
}
