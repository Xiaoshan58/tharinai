const J=(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
const enc=new TextEncoder(),b64=u=>btoa(String.fromCharCode(...new Uint8Array(u))),ub=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const rnd=n=>b64(crypto.getRandomValues(new Uint8Array(n))).replace(/[+/=]/g,'');
const sha=async s=>b64(await crypto.subtle.digest('SHA-256',enc.encode(s)));
async function pbk(pw,salt){const k=await crypto.subtle.importKey('raw',enc.encode(pw),'PBKDF2',false,['deriveBits']);return b64(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:100000},k,256))}
const hashPw=async pw=>{const s=crypto.getRandomValues(new Uint8Array(16));return b64(s)+':'+await pbk(pw,s)};
const checkPw=async(pw,st)=>{const[s,h]=st.split(':');return await pbk(pw,ub(s))===h};
async function mail(env,to,subject,text){if(!env.RESEND_API_KEY){console.log('mail skipped: RESEND_API_KEY is not set');return}try{const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:env.MAIL_FROM,to,subject,text})});if(!r.ok)console.log('mail failed',r.status,await r.text())}catch(e){console.log('mail error',String(e))}}
async function session(DB,uid){const t=rnd(32);await DB.batch([DB.prepare('DELETE FROM sessions WHERE expires<?1').bind(Date.now()),DB.prepare('INSERT INTO sessions VALUES(?1,?2,?3)').bind(await sha(t),uid,Date.now()+30*864e5)]);return t}
export async function onRequest({request,env}){
const DB=env.DB,m=request.method,u=new URL(request.url),p=u.pathname.replace(/^\/api\/?/,'').replace(/\/$/,'');
let b={};if(m==='POST'||m==='PUT'){try{b=await request.json()}catch(e){}}
const email=String(b.email||'').trim().toLowerCase();
try{
if(m==='POST'&&p==='signup'){
 if(!/^\S+@\S+\.\S+$/.test(email)||String(b.password||'').length<8)return J({error:'Valid email and 8+ character password required'},400);
 if(await DB.prepare('SELECT 1 FROM users WHERE email=?1').bind(email).first())return J({error:'Email already registered'},409);
 const id=crypto.randomUUID(),name=String(b.name||'').trim().slice(0,60);
 await DB.prepare('INSERT INTO users VALUES(?1,?2,?3,?4,?5)').bind(id,email,name,await hashPw(b.password),Date.now()).run();
 return J({token:await session(DB,id),user:{email,name}})}
if(m==='POST'&&p==='login'){
 const r=await DB.prepare('SELECT * FROM users WHERE email=?1').bind(email).first();
 if(!r||!await checkPw(String(b.password||''),r.pw))return J({error:'Wrong email or password'},401);
 return J({token:await session(DB,r.id),user:{email:r.email,name:r.name}})}
if(m==='POST'&&p==='forgot'){
 const r=await DB.prepare('SELECT id FROM users WHERE email=?1').bind(email).first();
 if(r){const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%900000+100000);
  await DB.prepare('INSERT OR REPLACE INTO resets VALUES(?1,?2,?3,0)').bind(email,await sha(email+':'+code),Date.now()+30*6e4).run();
  await mail(env,email,'ClientFlow password reset code','Your ClientFlow reset code is '+code+'\nIt expires in 30 minutes. If you did not ask for this, ignore this email.')}
 return J({ok:1})}
if(m==='POST'&&p==='reset'){
 const r=await DB.prepare('SELECT * FROM resets WHERE email=?1').bind(email).first(),bad=()=>J({error:'Invalid or expired code'},400);
 if(!r||r.expires<Date.now()||r.tries>=5)return bad();
 if(String(b.password||'').length<8)return J({error:'Password must be 8+ characters'},400);
 if(r.code_hash!==await sha(email+':'+String(b.code||''))){await DB.prepare('UPDATE resets SET tries=tries+1 WHERE email=?1').bind(email).run();return bad()}
 const us=await DB.prepare('SELECT id FROM users WHERE email=?1').bind(email).first();if(!us)return bad();
 await DB.batch([DB.prepare('UPDATE users SET pw=?1 WHERE id=?2').bind(await hashPw(b.password),us.id),DB.prepare('DELETE FROM sessions WHERE user_id=?1').bind(us.id),DB.prepare('DELETE FROM resets WHERE email=?1').bind(email)]);
 return J({ok:1})}
// ---- signed-in routes ----
const tk=(request.headers.get('Authorization')||'').slice(7);
const me=tk?await DB.prepare('SELECT u.id,u.email,u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?1 AND s.expires>?2').bind(await sha(tk),Date.now()).first():null;
if(!me)return J({error:'Please log in'},401);
if(m==='POST'&&p==='logout'){await DB.prepare('DELETE FROM sessions WHERE token_hash=?1').bind(await sha(tk)).run();return J({ok:1})}
if(m==='GET'&&p==='data'){const r=await DB.prepare('SELECT json,updated FROM data WHERE user_id=?1').bind(me.id).first();return J(r?{...JSON.parse(r.json),updated:r.updated}:{})}
if(m==='PUT'&&p==='data'){const j=JSON.stringify({records:b.records||[],expenses:b.expenses||[],bz:b.bz||null,dt:b.dt||null,ls:b.ls||null,ph:typeof b.ph==='string'&&b.ph.length<200000?b.ph:''});if(j.length>1500000)return J({error:'Data too large'},413);
 await DB.prepare('INSERT OR REPLACE INTO data VALUES(?1,?2,?3)').bind(me.id,j,Date.now()).run();return J({ok:1})}
if(m==='POST'&&p==='share'){
 const body=String(b.body||'').slice(0,20000),title=String(b.title||'Income report').slice(0,120);
 if(!/^\S+@\S+\.\S+$/.test(email))return J({error:'Enter a valid recipient email'},400);
 if(email===me.email)return J({error:'You cannot send a report to yourself'},400);
 await DB.prepare('INSERT INTO shares VALUES(?1,?2,?3,?4,?5,?6,?7,?8)').bind(crypto.randomUUID(),me.id,me.name,me.email,email,title,body,Date.now()).run();
 await mail(env,email,(me.name||me.email)+' shared a report with you','"'+title+'" was shared with you on ClientFlow.\nLog in with this email at '+u.origin+' and open Account > Shared with me.');
 return J({ok:1})}
if(m==='GET'&&p==='shares'){const r=await DB.prepare('SELECT id,from_name,from_email,title,body,created FROM shares WHERE to_email=?1 ORDER BY created DESC LIMIT 50').bind(me.email).all();return J({shares:r.results||[]})}
if(m==='DELETE'&&p.startsWith('shares/')){await DB.prepare('DELETE FROM shares WHERE id=?1 AND (to_email=?2 OR from_id=?3)').bind(p.slice(7),me.email,me.id).run();return J({ok:1})}
if(m==='POST'&&p==='access'){
 const bid=String(b.biz_id||'').slice(0,40),bn=String(b.biz_name||'Business').slice(0,40);
 if(!/^\S+@\S+\.\S+$/.test(email))return J({error:'Enter a valid email'},400);
 if(email===me.email)return J({error:'That is your own email'},400);
 if(!await DB.prepare('SELECT 1 FROM users WHERE email=?1').bind(email).first())return J({error:'No account with that email yet. Ask them to sign up first.'},404);
 await DB.prepare('INSERT OR REPLACE INTO access VALUES(?1,?2,?3,?4,?5,?6,?7,?8)').bind(crypto.randomUUID(),me.id,me.name,me.email,bid,bn,email,Date.now()).run();
 await mail(env,email,(me.name||me.email)+' shared "'+bn+'" insights with you','Log in at '+u.origin+' and open the Insights tab to view it (view only).');
 return J({ok:1})}
if(m==='GET'&&p==='access'){const r=await DB.prepare('SELECT id,biz_id,biz_name,to_email FROM access WHERE owner_id=?1').bind(me.id).all();return J({access:r.results||[]})}
if(m==='GET'&&p==='shared'){const r=await DB.prepare('SELECT id,owner_name,owner_email,biz_name FROM access WHERE to_email=?1 ORDER BY created DESC').bind(me.email).all();return J({shared:r.results||[]})}
if(m==='GET'&&p.startsWith('shared/')){
 const a=await DB.prepare('SELECT * FROM access WHERE id=?1 AND to_email=?2').bind(p.slice(7),me.email).first();if(!a)return J({error:'No access'},404);
 const d=await DB.prepare('SELECT json FROM data WHERE user_id=?1').bind(a.owner_id).first();let x={};try{x=d?JSON.parse(d.json):{}}catch(e){}
 const bz=(x.bz||[]).find(q=>q.id===a.biz_id),dt=(x.dt&&x.dt[a.biz_id])||{};
 return J({name:bz?bz.name:a.biz_name,owner:a.owner_name||a.owner_email,r:(dt.r||[]).map(q=>({id:q.id,name:q.name,service:q.service,qty:q.qty,price:q.price,dur:q.dur,start:q.start,hist:q.hist})),e:(dt.e||[]).map(q=>({id:q.id,d:q.d,t:q.t,a:q.a,c:q.c,m:q.m,v:q.v,l:q.l})),i:(dt.i||[]).map(q=>({id:q.id,d:q.d,t:q.t,a:q.a,c:q.c,m:q.m,cn:q.cn,l:q.l})),cur:(bz&&bz.cur)||'USD'})}
if(m==='DELETE'&&p.startsWith('access/')){await DB.prepare('DELETE FROM access WHERE id=?1 AND (owner_id=?2 OR to_email=?3)').bind(p.slice(7),me.id,me.email).run();return J({ok:1})}
if(m==='POST'&&p==='password'){
 const u0=await DB.prepare('SELECT pw FROM users WHERE id=?1').bind(me.id).first();
 if(!u0||!await checkPw(String(b.old||''),u0.pw))return J({error:'Current password is wrong'},400);
 if(String(b.password||'').length<8)return J({error:'New password must be 8+ characters'},400);
 await DB.batch([DB.prepare('UPDATE users SET pw=?1 WHERE id=?2').bind(await hashPw(b.password),me.id),DB.prepare('DELETE FROM sessions WHERE user_id=?1 AND token_hash!=?2').bind(me.id,await sha(tk))]);
 return J({ok:1})}
return J({error:'Not found'},404)
}catch(e){return J({error:'Server error'},500)}}
