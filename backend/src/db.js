const { Pool } = require('pg');
const { PGlite } = require('@electric-sql/pglite');
const { randomUUID } = require('node:crypto');
const schema = `
CREATE TABLE IF NOT EXISTS users (
 id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS monitors (
 id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, url TEXT NOT NULL,
 method TEXT NOT NULL CHECK(method IN ('GET','HEAD')), interval_seconds INT NOT NULL CHECK(interval_seconds BETWEEN 30 AND 3600),
 timeout_ms INT NOT NULL CHECK(timeout_ms BETWEEN 1000 AND 15000), enabled BOOLEAN NOT NULL DEFAULT true,
 created_at TIMESTAMPTZ DEFAULT now(), next_check_at TIMESTAMPTZ DEFAULT now(),
 lease_id UUID, lease_until TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','up','down'))
);
CREATE INDEX IF NOT EXISTS monitors_owner ON monitors(user_id);
CREATE INDEX IF NOT EXISTS monitors_due ON monitors(next_check_at) WHERE enabled;
CREATE TABLE IF NOT EXISTS checks (
 id UUID PRIMARY KEY, monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
 checked_at TIMESTAMPTZ DEFAULT now(), ok BOOLEAN NOT NULL, status_code INT, latency_ms INT NOT NULL, error TEXT
);
CREATE INDEX IF NOT EXISTS checks_monitor_time ON checks(monitor_id, checked_at DESC);
CREATE TABLE IF NOT EXISTS incidents (
 id UUID PRIMARY KEY, monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
 started_at TIMESTAMPTZ DEFAULT now(), resolved_at TIMESTAMPTZ, reason TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_incident ON incidents(monitor_id) WHERE resolved_at IS NULL;
`;
async function createDb({url=process.env.DATABASE_URL, path=process.env.LOCAL_DB_PATH || './data/apidoctor'}={}) {
 let driver;
 if(url) {
   const pool = new Pool({connectionString:url});
   driver={query:(s,p)=>pool.query(s,p), transaction:async fn=>{
     const c=await pool.connect(); try {await c.query('BEGIN'); const result=await fn(c); await c.query('COMMIT'); return result;}
     catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();}
   }, close:()=>pool.end()};
 } else {
   const db=new PGlite(path); await db.waitReady;
   driver={query:(s,p)=>db.query(s,p), transaction:fn=>db.transaction(fn), close:()=>db.close()};
 }
 if(url) await driver.query(schema); else for(const sql of schema.split(';').filter(x=>x.trim())) await driver.query(sql);
 const q=async(s,p=[]) => (await driver.query(s,p)).rows;
 const one=async(s,p=[]) => (await q(s,p))[0];
 const monitorFields='id,user_id,name,url,method,interval_seconds,timeout_ms,enabled,created_at,next_check_at,status';
 return {
  close:driver.close,
  getUserByEmail:email=>one('SELECT * FROM users WHERE email=$1',[email]),
  getUser:id=>one('SELECT id,email,name,created_at FROM users WHERE id=$1',[id]),
  createUser:async({name,email,passwordHash})=>one('INSERT INTO users(id,name,email,password_hash) VALUES($1,$2,$3,$4) RETURNING id,name,email',[randomUUID(),name,email,passwordHash]),
  list:uid=>q(`SELECT ${monitorFields}, (SELECT latency_ms FROM checks c WHERE c.monitor_id=m.id ORDER BY checked_at DESC LIMIT 1) AS last_latency_ms,
    (SELECT checked_at FROM checks c WHERE c.monitor_id=m.id ORDER BY checked_at DESC LIMIT 1) AS last_checked_at,
    (SELECT ROUND(100.0*AVG(CASE WHEN ok THEN 1 ELSE 0 END),2) FROM checks c WHERE c.monitor_id=m.id AND checked_at >= now()-interval '24 hours') AS uptime
    FROM monitors m WHERE user_id=$1 ORDER BY created_at DESC`,[uid]),
  get:(uid,id)=>one(`SELECT ${monitorFields} FROM monitors WHERE user_id=$1 AND id=$2`,[uid,id]),
  add:(uid,m)=>one(`INSERT INTO monitors(id,user_id,name,url,method,interval_seconds,timeout_ms)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${monitorFields}`,[randomUUID(),uid,m.name,m.url,m.method,m.interval_seconds,m.timeout_ms]),
  update:(uid,id,m)=>one(`UPDATE monitors SET name=$3,url=$4,method=$5,interval_seconds=$6,timeout_ms=$7,enabled=$8,
    next_check_at=CASE WHEN enabled=false AND $8=true THEN now() ELSE next_check_at END
    WHERE user_id=$1 AND id=$2 AND (lease_until IS NULL OR lease_until<now()) RETURNING ${monitorFields}`,[uid,id,m.name,m.url,m.method,m.interval_seconds,m.timeout_ms,m.enabled]),
  remove:(uid,id)=>one('DELETE FROM monitors WHERE user_id=$1 AND id=$2 RETURNING id',[uid,id]),
  due:()=>q('SELECT id FROM monitors WHERE enabled AND next_check_at<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY next_check_at LIMIT 100'),
  claim:(id,force=false)=>one(`UPDATE monitors SET lease_id=$2, lease_until=now()+interval '45 seconds' WHERE id=$1 AND enabled
   AND (lease_until IS NULL OR lease_until<now()) AND ($3 OR next_check_at<=now()) RETURNING *`,[id,randomUUID(),force]),
  finish:async(m,result)=>driver.transaction(async tx=>{
    const changed=(await tx.query(`UPDATE monitors SET status=$3, next_check_at=now()+interval_seconds*interval '1 second',lease_id=NULL,lease_until=NULL
     WHERE id=$1 AND lease_id=$2 AND lease_until>now() RETURNING id,user_id`,[m.id,m.lease_id,result.ok?'up':'down'])).rows[0];
    if(!changed) return false;
    await tx.query('INSERT INTO checks(id,monitor_id,ok,status_code,latency_ms,error) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),m.id,result.ok,result.statusCode,result.latencyMs,result.error]);
    if(!result.ok) await tx.query('INSERT INTO incidents(id,monitor_id,reason) VALUES($1,$2,$3) ON CONFLICT (monitor_id) WHERE resolved_at IS NULL DO NOTHING',[randomUUID(),m.id,result.error || 'Health check failed']);
    else await tx.query('UPDATE incidents SET resolved_at=now() WHERE monitor_id=$1 AND resolved_at IS NULL',[m.id]);
    return true;
  }),
  history:(uid,id)=>q(`SELECT c.id,c.checked_at,c.ok,c.status_code,c.latency_ms,c.error FROM checks c JOIN monitors m ON m.id=c.monitor_id
    WHERE m.user_id=$1 AND m.id=$2 ORDER BY checked_at DESC LIMIT 100`,[uid,id]),
  recent:uid=>q(`SELECT c.id,c.checked_at,c.ok,c.status_code,c.latency_ms,c.error,m.name,m.id AS monitor_id FROM checks c
    JOIN monitors m ON m.id=c.monitor_id WHERE m.user_id=$1 ORDER BY c.checked_at DESC LIMIT 20`,[uid]),
  incidents:uid=>q(`SELECT i.*,m.name,m.url FROM incidents i JOIN monitors m ON m.id=i.monitor_id WHERE m.user_id=$1 ORDER BY started_at DESC LIMIT 100`,[uid]),
  stats:uid=>one(`SELECT COUNT(*)::int AS checks, COUNT(*) FILTER(WHERE ok)::int AS successful,
    ROUND(AVG(latency_ms) FILTER(WHERE ok))::int AS avg_latency_ms FROM checks c JOIN monitors m ON m.id=c.monitor_id
    WHERE m.user_id=$1 AND checked_at>=now()-interval '24 hours'`,[uid]),
  prune:()=>q("DELETE FROM checks WHERE checked_at < now()-interval '30 days'")
 };
}
module.exports={createDb};
