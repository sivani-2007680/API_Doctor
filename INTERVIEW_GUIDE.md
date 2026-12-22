# API Doctor — Interview preparation

## 45-second introduction
“API Doctor is an API health monitoring application. I wanted to detect downtime and slow responses without manually opening every API. A Node.js backend periodically checks endpoints, records latency and success in PostgreSQL, and creates incidents when checks fail. A React dashboard shows status, recent checks, and 24-hour availability. I designed check ownership and database leases so concurrent workers cannot commit conflicting results. Socket.IO delivers live updates, and I configured optional Redis/BullMQ for scheduled jobs. I can demonstrate both failure and recovery using local test endpoints.”

Use that as a template after running and understanding the code. Be transparent that AI assisted implementation; describe the code, decisions, tests and changes you personally understand.

## Resume bullets (adjust after verification)
**API Doctor | Node.js, Express, React, PostgreSQL, Socket.IO, Redis/BullMQ**
- Built and tested an API health monitoring dashboard with configurable background checks, response-time analytics, 24-hour availability, and failure/recovery incident tracking.
- Implemented JWT authentication, bcrypt hashing, owner-scoped REST APIs, and transactional result persistence with atomic database leases and incident deduplication.
- Added real-time check notifications using Socket.IO and configured an optional Redis-backed BullMQ worker for asynchronous job processing.

Only mention Redis/BullMQ on the resume as configured/integrated unless you personally test that mode; do not invent scale numbers or results.

## Interview questions
1. **Why use a background worker?** Monitoring belongs on the server and must continue when the user closes the dashboard. The scheduler finds due monitors and invokes or queues work.
2. **What happens on a check?** Scheduler queries due times, worker claims a monitor atomically, resolves and validates a target IP, makes an HTTP request with timeout, persists the result and incident change in one transaction, and emits a room-scoped event.
3. **Why PostgreSQL?** Users, monitors, checks and incidents are relational. FK constraints, indexes and transactions keep the data consistent; historical queries use indexes. The development database uses PGlite, an embedded PostgreSQL runtime.
4. **How do concurrent workers avoid duplicate commits?** Conditional UPDATE grants a lease to only one worker. A random lease ID fences stale workers. A partial unique index prevents more than one unresolved incident per monitor. External check requests themselves may be repeated after crashes.
5. **Why Redis/BullMQ?** Separates scheduling from execution and provides durable queued work and configurable concurrency. It does not itself guarantee exactly-once work. A database lease keeps writes safe even when jobs are repeated.
6. **Why Socket.IO when REST exists?** REST provides snapshots and CRUD, Socket.IO pushes change notifications as checks finish, and periodic refresh restores the latest snapshot if events are missed.
7. **How is authentication different from authorization?** Token verification proves identity; every data operation constrains rows by the authenticated user ID, limiting access to their own monitors.
8. **How are passwords stored?** bcrypt salts and hashes passwords; login uses bcrypt.compare. Unique email index prevents duplicate registration even if two requests race.
9. **How is uptime calculated?** Healthy samples / total samples in the last 24 hours × 100. This is sampled availability, not precise time-based SLA. No checks means “—”.
10. **Why can't every HTTP 200 prove the application works?** It only confirms the endpoint returned expected status. Semantic checks and synthetic workflows would be a future improvement.
11. **What is SSRF and why here?** Letting users supply URLs could cause the server to contact private infrastructure. This implementation rejects non-public IPv4 targets, restricts ports, validates DNS A answers and pins the selected IP, follows no redirects, and uses time limits; production must additionally enforce egress policy.
12. **What happens if the database dies or a worker crashes?** A failed transaction commits nothing. Lease expiry permits later work to retry. Monitoring is not guaranteed during downtime; readiness, alerting and retry policies need more work for a production SLA.
13. **Why transactions and indexes?** Transaction couples monitor status, check history and incident state. Unique email and one-open-incident indexes enforce constraints, due/monitor-time indexes speed queries. Indexes add write overhead.
14. **How would you scale it?** Use PostgreSQL + Redis, shared worker queue, separate execution processes, distributed rate limits, Socket.IO Redis adapter, partitioning/retention of checks, outbound network controls, dashboards and load tests. Do not imply these are already deployed.
15. **How did you test it?** Automated integration tests exercise auth, isolation, validation, competing claims, stale leases, incident lifecycle, real HTTP fixture success/failure/timeout, and owner-specific socket delivery. Run them yourself and explain one test in detail.

## Your fast mastery plan (two focused hours)
- 25 min: run demo, register, add, pause, resume and delete monitors. Inspect the browser network tab.
- 30 min: follow the request path through routes.js → auth.js → db.js and explain each SQL table.
- 30 min: trace worker.js → probe.js → db.finish(); draw the race condition and lease.
- 20 min: explain metrics, incidents and Socket.IO. Predict what happens when the browser closes or the server restarts.
- 15 min: run tests, answer questions 2, 4, 5, 7 and 11 without notes.

## One task to make this yours
Add an expected status-code setting per monitor. Modify the database schema, request validation, worker probe and React form; write a test. Be prepared to explain why the change is needed and what can go wrong. Do this yourself with coaching before interviews.
