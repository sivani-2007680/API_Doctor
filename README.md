# API Doctor

API Doctor is an API uptime and latency monitoring application. It continuously sends HTTP health checks from a backend worker, stores results, identifies failure/recovery incidents, and streams live updates to a React dashboard. A browser does not have to stay open.

## Quick start (Windows PowerShell)

**Requirements:** Node.js 22.12+ (Node 24 recommended). Internet is needed the first time dependencies are installed; the local demonstration does not require external internet, MongoDB, Redis, Atlas, Docker or a cloud account.

1. Extract this ZIP. Open the extracted **API Doctor** project root in VS Code (the folder containing `backend`, `frontend`, and this README).
2. Open **Terminal → New Terminal**. Confirm you are in the root:
   ```powershell
   Get-Location
   node -v
   dir
   ```
3. Install the dependencies:
   ```powershell
   npm run setup
   ```
4. Make a local environment file (recommended, not required for a quick demo):
   ```powershell
   Copy-Item backend/.env.example backend/.env
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
   Copy the printed value into `backend/.env` as `JWT_SECRET=YOUR_GENERATED_VALUE` (uncomment it). Never commit the real file.
5. Build and start:
   ```powershell
   npm run build
   npm start
   ```
6. In your web browser visit **http://127.0.0.1:5000**. Select **Create an account**, then **Add demo monitors**. The three local endpoints perform real HTTP checks: a successful service, a slower service, and a service that returns HTTP 503. Wait a few seconds for the first checks. Each is scheduled every 30 seconds.
7. Click a row to view its history, check manually, pause/resume, update or delete the monitor. Visit Incidents to see failures. To use a real endpoint, enter an HTTP(S) public API URL that you are authorized to monitor.

Stop with Ctrl+C. Do not open the HTML file directly. You need only one terminal in this mode. The prebuilt frontend is included; rebuilding is recommended after edits.

### Development mode (two PowerShell terminals in project root)
```powershell
npm run dev:backend
```
```powershell
npm run dev:frontend
```
Visit http://localhost:5173. Vite proxies API and Socket.IO traffic to port 5000. Leave the backend running; it schedules checks even after the frontend closes.

### Database & queue options

- **Default:** embedded PostgreSQL via PGlite (WASM), persisted in `backend/data/apidoctor`. The scheduler is entirely local. No managed database or Redis required. Local mode is designed for a single process.
- **PostgreSQL:** install PostgreSQL and create a database/user, then set `DATABASE_URL` in `backend/.env` and restart. The app initializes tables and indexes automatically. No MongoDB dependency.
- **Redis + BullMQ:** configure `REDIS_URL` to a running Redis instance. Periodic jobs are put into a BullMQ queue and processed by a worker with concurrency 5. If omitted, the in-process scheduler runs at most five periodic checks simultaneously. Manual checks execute directly through the same lease mechanism.
- **Docker Compose (optional configuration):** once Docker Desktop is available, put a strong, random `JWT_SECRET` in a **root** `.env` (not backend/.env), then run `docker compose up --build`. App is bound to loopback at port 5000 and connects to containerized PostgreSQL and Redis. Demo endpoints are disabled in this configuration. Local-development DB credentials in Compose are not production credentials. This configuration is provided but was not runtime-tested here.

## Features
- Account registration and login with bcrypt password hashing and signed, expiring JWTs.
- Ownership checks on monitor, check history and incident queries.
- Create, list, edit, pause, resume and delete monitors. GET/HEAD, intervals 30–3600 seconds, timeouts 1–15 seconds.
- Automatic checks, HTTP status classification (2xx healthy), response latency measured through response headers, and failure reasons.
- 24-hour check-weighted uptime and average successful latency, per-monitor histories, and visual response-time dashboard.
- Incident opened on first failure, deduplicated via partial unique index, closed on successful recovery; in-app alert history. No email/SMS provider configured.
- Real-time Socket.IO events to the authenticated user's room; polling every 15 seconds is a fallback.
- Database-backed atomic check lease with lease ID fencing, history retention (30 days) and optional Redis queue.
- Limits, request validation, short HTTP timeouts, restricted public IPv4 DNS resolution, pinned DNS addresses, no redirects or response body storage, and same-origin frontend.

## Architecture

```
Browser / React dashboard
    |  HTTPS in deployed environment; JSON + JWT
    v
Express API → auth / validation → route handlers → PostgreSQL repository
    ^                                                |
    | Socket.IO (user room)                           | due monitors
    |                                                v
    +---------- check outcome + incident ------ Scheduler (every 2s)
                                                    |
                                       optional Redis / BullMQ queue
                                                    |
                                               Check worker
                                                    |
                                           HTTP(S) endpoint
```

The worker atomically claims a due monitor using a database UPDATE with a 45-second lease. Its timeout is at most 15 seconds. A transaction verifies that the lease identifier is still current and atomically updates the monitor, writes a check, and opens or resolves an incident. A stale worker cannot publish results after another worker takes the lease. The next check is scheduled after completion. DB constraints and ownership are the source of truth, not Redis.

## API reference

All monitor routes require `Authorization: Bearer <JWT>`.

| Method | Route | Purpose |
|---|---|---|
| GET | /api/health | Process health/config mode |
| POST | /api/auth/register | Register (name, email, password) |
| POST | /api/auth/login | Login (email, password) |
| GET | /api/me | Current account |
| GET | /api/dashboard | Monitors, stats, incidents, recent checks |
| GET | /api/monitors | List own monitors |
| POST | /api/monitors | Create |
| GET | /api/monitors/:id | Details + last 100 checks |
| PATCH | /api/monitors/:id | Update fields or pause/resume |
| DELETE | /api/monitors/:id | Delete monitor and history |
| POST | /api/monitors/:id/check | Run immediate check |
| GET | /api/incidents | Last 100 incidents |
| POST | /api/demo | Add local demo targets (local development only) |

Example create body:
```json
{"name":"Health endpoint","url":"https://example.com","method":"GET","interval_seconds":60,"timeout_ms":5000}
```

Status codes: 201 creates; 200 successful reads/updates; 204 delete; 400 malformed data; 401 invalid auth; 404 unknown or another owner's resource; 409 conflicts; 429 rate limiting.

## Testing
From the project root after setup: `npm test` and `npm run build`. Integration tests use a temporary in-memory PGlite database, mock check outcomes for state logic, actual localhost HTTP fixtures for probe behaviour, and a real Socket.IO client for event isolation. Tests do not hit third-party APIs.

## Project layout
```
backend/
  index.js            startup, configuration, shutdown
  src/
    app.js            Express + Socket.IO wiring, middleware, demo endpoints
    routes.js         API handlers, validation, rate limits
    auth.js           bcrypt, JWT, identity middleware
    db.js             PostgreSQL schema, transactions, repository
    worker.js         scheduling, BullMQ and atomic lease execution
    probe.js          safe URL checking, DNS pinning, timeouts
  test/               backend tests
frontend/
  src/main.jsx        React dashboard, authentication, forms, history
  src/style.css       responsive dashboard styling
  vite.config.js      local dev proxy
Dockerfile, compose.yaml
INTERVIEW_GUIDE.md
```

## Known boundaries and next steps

This is an internship portfolio project, not a finished multi-tenant production service. Production would additionally require TLS and secret management, distributed rate limits, database migrations/backups, network egress restrictions, SSRF hardening review, metrics/logs, load testing, notification provider, check activity retention policy and a more robust monitor quota. Account password recovery and refresh tokens are not implemented. JWTs are stored in sessionStorage (not persistent localStorage); production could use secure HTTP-only cookies with appropriate CSRF controls instead. Browser users should re-login after a development restart if JWT_SECRET was not set.

Periodic jobs in local mode run inside the server process: monitoring stops if the server shuts down, not if the browser closes. In Redis mode jobs survive transient worker restarts subject to Redis persistence. Socket events are emitted by the process completing a check; multi-instance deployment would need a shared Socket.IO adapter/event bus for immediate fanout to every node (polling still refreshes). No claim of exactly-once execution is made: the lease protects committed database state, not network request side effects. A check can be repeated after a crashed worker. Checks are limited to public IPv4 endpoints and conventional ports; no private networking or arbitrary credentials. Use only endpoints you are authorized to monitor. The demo has no external service dependencies once packages are installed.

No throughput/uptime benchmark claims are included. Verify and run the application yourself before listing it on a resume.
