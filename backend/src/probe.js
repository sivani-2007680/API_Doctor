const http=require('node:http');
const https=require('node:https');
const dns=require('node:dns/promises');
const net=require('node:net');
const ipaddr=require('ipaddr.js');
function publicIPv4(ip) {
 return net.isIP(ip)===4 && ipaddr.parse(ip).range()==='unicast';
}
function parseTarget(raw,{demoOrigin}={}) {
 let u; try{u=new URL(raw);}catch{throw new Error('Enter a valid HTTP or HTTPS URL');}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash) throw new Error('Only HTTP(S) URLs without credentials or fragments are supported');
 const demo=Boolean(demoOrigin && u.origin===demoOrigin && ['/demo/healthy','/demo/slow','/demo/failure'].includes(u.pathname) && !u.search);
 if(!demo && u.port) throw new Error('Only default HTTP and HTTPS ports are supported');
 if(!demo && (u.hostname==='localhost'||u.hostname.endsWith('.localhost')||u.hostname.endsWith('.local')||u.hostname.endsWith('.')||u.hostname.startsWith('[')||!u.hostname.includes('.'))) throw new Error('Only public IPv4 hosts are supported');
 if(!demo && net.isIP(u.hostname) && !publicIPv4(u.hostname)) throw new Error('Private and reserved addresses are blocked');
 return {u,demo};
}
async function resolveTarget(raw,{demoOrigin,resolve4=dns.resolve4}={}) {
 const {u,demo}=parseTarget(raw,{demoOrigin});
 if(demo) return {u,ip:'127.0.0.1'};
 const addresses=net.isIP(u.hostname)?[u.hostname]:await resolve4(u.hostname);
 if(!addresses.length||!addresses.every(publicIPv4)) throw new Error('DNS resolved to a blocked or unsupported address');
 return {u,ip:addresses[0]};
}
async function probe(m,options={}) {
 const start=performance.now(); let req, timer;
 const elapsed=()=>Math.round(performance.now()-start);
 try {
  const result=await Promise.race([
    (async()=>{
      const {u,ip}=await resolveTarget(m.url,options);
      if(elapsed()>=m.timeout_ms) throw new Error('Request timed out');
      return new Promise((resolve,reject)=>{
        const client=u.protocol==='https:'?https:http;
        req=client.request(u,{method:m.method,agent:false,family:4,autoSelectFamily:false,
          lookup:(_h,opts,cb)=>opts.all?cb(null,[{address:ip,family:4}]):cb(null,ip,4),
          headers:{'User-Agent':'API-Doctor/1.0','Accept':'*/*'}},res=>{
          const code=res.statusCode; const ok=code>=200&&code<300;
          resolve({ok,statusCode:code,latencyMs:elapsed(),error:ok?null:`HTTP ${code}`});
          res.destroy();
        });
        req.on('error',reject); req.end();
      });
    })(),
    new Promise((_,reject)=>{timer=setTimeout(()=>{req?.destroy();reject(new Error('Request timed out'));},m.timeout_ms);})
  ]);
  return result;
 } catch(e) {
   let error=e.message;
   if(e.code) error=({ENOTFOUND:'DNS lookup failed',ENODATA:'No IPv4 address',ECONNREFUSED:'Connection refused',ECONNRESET:'Connection reset',CERT_HAS_EXPIRED:'TLS certificate expired',UNABLE_TO_VERIFY_LEAF_SIGNATURE:'TLS verification failed'})[e.code]||'Network or TLS error';
   return {ok:false,statusCode:null,latencyMs:elapsed(),error:String(error).slice(0,160)};
 } finally{clearTimeout(timer);}
}
module.exports={parseTarget,publicIPv4,resolveTarget,probe};
