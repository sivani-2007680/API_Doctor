const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {createDb}=require('../src/db');
const {createApp}=require('../src/app');
const {parseTarget,resolveTarget,probe,publicIPv4}=require('../src/probe');
const {io}=require('../../frontend/node_modules/socket.io-client');
const {createServer}=require('node:http');
let instance,base,alice,bob,monitor,db,fixture,probeMode='down';
const pass='a-good-password';
async function call(path,{token,method='GET',body}={}){
 const res=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 return {status:res.status,data:res.status===204?null:await res.json()};
}
before(async()=>{
 db=await createDb({url:'',path:'memory://'});
 instance=await createApp({db,secret:'a sufficiently long test secret for api doctor',autoStart:false,probeFn:async()=>({ok:probeMode==='up',statusCode:probeMode==='up'?200:503,latencyMs:42,error:probeMode==='up'?null:'HTTP 503'})});
 await new Promise(r=>instance.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+instance.server.address().port;
});
after(async()=>{await instance?.close();});
test('register, hash password, duplicate email, login, JWT protection',async()=>{
 let r=await call('/auth/register',{method:'POST',body:{name:'Alice',email:'Alice@example.com',password:pass}});
 assert.equal(r.status,201);alice=r.data;assert.ok(alice.token);assert.equal(alice.user.password_hash,undefined);
 const row=await db.getUserByEmail('alice@example.com');assert.notEqual(row.password_hash,pass);
 r=await call('/auth/register',{method:'POST',body:{name:'Alice',email:'ALICE@example.com',password:pass}});assert.equal(r.status,409);
 r=await call('/auth/login',{method:'POST',body:{email:'alice@example.com',password:'wrong'}});assert.equal(r.status,401);
 r=await call('/auth/login',{method:'POST',body:{email:'alice@example.com',password:pass}});assert.equal(r.status,200);
 assert.equal((await call('/dashboard')).status,401);
 assert.equal((await call('/dashboard',{token:alice.token+'bad'})).status,401);
 r=await call('/auth/register',{method:'POST',body:{name:'Bob',email:'bob@example.com',password:pass}});assert.equal(r.status,201);bob=r.data;
});
test('monitor creation, validation, owner isolation and safe updates',async()=>{
 const r=await call('/monitors',{token:alice.token,method:'POST',body:{name:'Demo',url:'https://example.com/health',interval_seconds:30}});
 assert.equal(r.status,201);monitor=r.data;
 assert.equal((await call('/monitors',{token:alice.token,method:'POST',body:{name:'Unsafe',url:'http://127.0.0.1/'}})).status,400);
 assert.equal((await call('/monitors',{token:alice.token,method:'POST',body:{name:'Bad',url:'https://example.com',interval_seconds:1}})).status,400);
 assert.equal((await call('/monitors/'+monitor.id,{token:bob.token})).status,404);
 assert.equal((await call('/monitors/'+monitor.id,{token:bob.token,method:'DELETE'})).status,404);
 assert.equal((await call('/monitors',{token:bob.token})).data.length,0);
 assert.equal((await call('/monitors/'+monitor.id,{token:alice.token,method:'PATCH',body:{name:'Checkout'}})).status,200);
});
test('atomic lease allows only one concurrent claim, stale completion fenced',async()=>{
 const [a,b]=await Promise.all([db.claim(monitor.id,true),db.claim(monitor.id,true)]);
 assert.equal([a,b].filter(Boolean).length,1);
 const m=a||b;
 assert.equal(await db.finish({...m,lease_id:'00000000-0000-0000-0000-000000000000'},{ok:true,statusCode:200,latencyMs:2,error:null}),false);
 assert.equal(await db.finish(m,{ok:false,statusCode:503,latencyMs:42,error:'HTTP 503'}),true);
 assert.equal(await db.finish(m,{ok:true,statusCode:200,latencyMs:1,error:null}),false);
});
test('manual checks, one incident over repeated failures, dashboard analytics and recovery',async()=>{
 let r=await call('/monitors/'+monitor.id+'/check',{token:alice.token,method:'POST'});assert.equal(r.status,200);assert.equal(r.data.ok,false);
 r=await call('/incidents',{token:alice.token});assert.equal(r.data.length,1);assert.equal(r.data[0].resolved_at,null);
 probeMode='up';r=await call('/monitors/'+monitor.id+'/check',{token:alice.token,method:'POST'});assert.equal(r.data.ok,true);
 r=await call('/dashboard',{token:alice.token});assert.equal(r.status,200);assert.equal(r.data.monitors[0].status,'up');assert.equal(r.data.stats.checks,3);assert.equal(r.data.stats.successful,1);assert.ok(r.data.incidents[0].resolved_at);
 const history=await call('/monitors/'+monitor.id,{token:alice.token});assert.equal(history.data.checks.length,3);
});
test('socket broadcasts only to authenticated owner',async()=>{
 const s1=io(base,{auth:{token:alice.token},forceNew:true}),s2=io(base,{auth:{token:bob.token},forceNew:true});
 try{
 await Promise.all([s1,s2].map(s=>new Promise((resolve,reject)=>{s.once('connect',resolve);s.once('connect_error',reject);})));
 let leaked=false;s2.on('check:complete',()=>leaked=true);
 const event=new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('no event')),2000);s1.once('check:complete',d=>{clearTimeout(t);resolve(d);});});
 await call('/monitors/'+monitor.id+'/check',{token:alice.token,method:'POST'});assert.equal((await event).monitorId,monitor.id);await new Promise(r=>setTimeout(r,150));assert.equal(leaked,false);
 }finally{s1.disconnect();s2.disconnect();}
});
test('pause, resume, delete and cascading history',async()=>{
 const p='/monitors/'+monitor.id;
 assert.equal((await call(p,{token:alice.token,method:'PATCH',body:{enabled:false}})).status,200);
 assert.equal((await call(p+'/check',{token:alice.token,method:'POST'})).status,409);assert.equal((await db.due()).length,0);
 assert.equal((await call(p,{token:alice.token,method:'PATCH',body:{enabled:true}})).status,200);assert.equal((await db.due()).length,1);
 assert.equal((await call(p,{token:alice.token,method:'DELETE'})).status,204);
 assert.equal((await call(p,{token:alice.token})).status,404);assert.equal((await call('/incidents',{token:alice.token})).data.length,0);
});
test('SSRF guard blocks private, reserved, credentialed, IPv6 and mixed DNS answers',async()=>{
 for(const ip of ['127.0.0.1','10.0.0.3','169.254.169.254','192.168.0.1','100.64.0.1','0.0.0.0','224.0.0.1','198.18.0.1'])assert.equal(publicIPv4(ip),false,ip);
 for(const u of ['http://localhost','http://[::1]','http://user:pass@example.com','ftp://example.com','http://example.com:8080','http://2130706433'])assert.throws(()=>parseTarget(u));
 await assert.rejects(resolveTarget('https://example.com',{resolve4:async()=>['8.8.8.8','127.0.0.1']}));
 assert.equal((await resolveTarget('https://example.com',{resolve4:async()=>['8.8.8.8']})).ip,'8.8.8.8');
});
test('real HTTP probe detects success, failure, redirects, latency and timeout',async()=>{
 fixture=createServer((req,res)=>{if(req.url==='/demo/healthy'){if(req.method==='HEAD'){res.writeHead(302,{Location:'/demo/failure'});res.end();}else res.end('ok');}else if(req.url==='/demo/failure'){res.statusCode=503;res.end('down');}else{setTimeout(()=>{res.end('slow');},1500);}});
 await new Promise(r=>fixture.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+fixture.address().port;
 try{
  const m={method:'GET',timeout_ms:1000};
  const ok=await probe({...m,url:origin+'/demo/healthy'},{demoOrigin:origin});assert.equal(ok.ok,true);assert.equal(ok.statusCode,200);
  const redirect=await probe({...m,method:'HEAD',url:origin+'/demo/healthy'},{demoOrigin:origin});assert.equal(redirect.ok,false);assert.equal(redirect.statusCode,302);
  const no=await probe({...m,url:origin+'/demo/failure'},{demoOrigin:origin});assert.equal(no.ok,false);assert.equal(no.statusCode,503);
  const timeout=await probe({...m,url:origin+'/demo/slow'},{demoOrigin:origin});assert.equal(timeout.ok,false);assert.match(timeout.error,/time|reset/i);
 }finally{await new Promise(r=>fixture.close(r));}
});
