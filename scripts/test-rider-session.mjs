// 10 Dec 2026: riders were signed out every few days while their login was still
// alive on the server. A token refresh that came back with an unclear answer (a
// 403 page from a proxy or filter) made the Supabase library drop the login on
// the phone. Real library, real rider-app.js: an unclear answer keeps the login,
// Supabase's own "this login is gone" still signs out.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
let JSDOM;try{({JSDOM}=require('jsdom'));}catch{({JSDOM}=createRequire('/tmp/novax-rider-test-deps/package.json')('jsdom'));}
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const html=read('rider.html');
const libs=['assets/vendor/supabase-2.117.2.js','nv-payment.js','nv-journey.js','rider-core.js','rider-app.js'].map(read);
const KEY='sb-rhzunbzbdzicajqtohwp-auth-token';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const uid='11111111-2222-4333-8444-555555555555';
const past=Math.floor(Date.now()/1000)-3600;
const jwt='h.'+b64({sub:uid,exp:past,role:'authenticated'})+'.s';
const session={access_token:jwt,refresh_token:'rt-old',token_type:'bearer',expires_in:3600,expires_at:past,user:{id:uid,email:'r@x.invalid',aud:'authenticated'}};

async function run(answer){
  const dom=new JSDOM(html,{url:'https://novaxlogistics.com/rider.html?nosw=1',runScripts:'outside-only'}),w=dom.window;
  w.localStorage.setItem(KEY,JSON.stringify(session));
  const seen=[];
  w.fetch=async(url,opt)=>{seen.push(String(url));
    if(/grant_type=refresh_token/.test(url))return answer();
    return new w.Response('[]',{status:200,headers:{'content-type':'application/json'}});};
  w.navigator.serviceWorker=undefined;w.HTMLCanvasElement.prototype.getContext=()=>null;
  for(const s of libs){try{w.eval(s);}catch(e){}}
  await wait(600);
  const out={kept:w.localStorage.getItem(KEY)!==null,refreshes:seen.filter(u=>/refresh_token/.test(u)).length};
  w.close();return out;
}
const json=(status,body)=>()=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const page=status=>()=>new Response('<html>Access denied</html>',{status,headers:{'content-type':'text/html'}});

let r=await run(page(403));
assert.ok(r.refreshes>=1,'a refresh was tried');assert.equal(r.kept,true,'a 403 page from a proxy keeps the login');
r=await run(json(400,{msg:'something odd'}));assert.equal(r.kept,true,'a 400 with no code keeps the login');
r=await run(json(429,{code:'over_request_rate_limit',msg:'Request rate limit reached'}));assert.equal(r.kept,true,'rate limit keeps the login');
r=await run(json(400,{code:'refresh_token_not_found',msg:'Invalid Refresh Token: Refresh Token Not Found'}));assert.equal(r.kept,false,'Supabase saying the login is gone still signs out');
r=await run(json(403,{code:'session_not_found',msg:'Session not found'}));assert.equal(r.kept,false,'a deleted session still signs out');
console.log('RIDER SESSION CHECKS PASSED: unclear refresh answers keep the login; refresh_token_not_found and session_not_found still sign out.');
