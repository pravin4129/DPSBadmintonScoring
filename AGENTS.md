# Badminton Scoring App

Implements `Badminton-Scoring-App-Requirements-Specification.md`: vanilla JS PWA + Node.js (built-ins only), JSON-file storage, no build step.

- Run: `npm start` (http://localhost:3000, env `PORT`, `DATA_DIR`, `BACKUP_DIR`). Default login `admin` / `admin123` (also `referee1`, `referee2` / `ref123`).
- Test: `npm test` (engine acceptance criteria + API flow, uses a temp data dir).
- `server.mjs`: REST API, SSE (`/api/stream`), atomic JSON writes, reference checks, match locks.
- `public/js/engine.js`: shared scoring rules, standings, line-up validation (used by server and browser).
- `public/js/views-*.js`: screens per role (public, admin, referee, captain). `store.js` holds client state.
- Runtime data lives in `data/` and `backups/` (git-ignored). Organiser can load demo data from Setup.
