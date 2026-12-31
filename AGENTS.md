# Badminton Scoring App

Implements `Badminton-Scoring-App-Requirements-Specification.md`: vanilla JS PWA + Node.js (built-ins only), JSON-file storage, no build step.

- Run: `npm start` (http://localhost:3000, env `PORT`, `DATA_DIR`, `BACKUP_DIR`, `DEFAULT_PASSWORD`). Default login `admin` / `DEFAULT_PASSWORD` (defaults to `123456`).
- Test: `npm test` (engine acceptance criteria + API flow, uses a temp data dir).
- `server.mjs`: REST API, SSE (`/api/stream`), atomic JSON writes, reference checks, match locks.
- `public/js/engine.js`: shared scoring rules, standings, line-up validation (used by server and browser).
- `public/js/views-*.js`: screens per role (public, admin, referee, captain). `store.js` holds client state.
- Runtime data lives in `data/` and `backups/` (git-ignored). Organiser can load demo data from Setup (captain passwords: 123456).

## OCI Object Storage Integration

The app uses Oracle Cloud Infrastructure (OCI) Object Storage as the **primary database** when configured. Local JSON files serve as a fallback/cache.

### Storage Architecture

- **Primary Storage**: OCI Object Storage (when configured via PAR URL)
- **Local Cache**: JSON files in `data/` directory (always maintained for fast access)
- **Startup Behavior**: On server start, data is loaded from OCI first, then falls back to local files if OCI is unavailable
- **Write Behavior**: All writes go to both OCI (async) and local files (sync)
- **Read Behavior**: All reads come from local cache (fast), with OCI being the source of truth

### Environment Variables

To enable OCI as the primary database, set the following environment variable:

- `DEFAULT_PASSWORD` - Fallback password for all roles. Defaults to `123456`
- `ADMIN_PASSWORD`, `ORGANISER_PASSWORD`, `REFEREE_PASSWORD`, `CAPTAIN_PASSWORD` - Optional per-role passwords. When set, they are re-applied to every user of that role at each startup
- `OCI_PAR_URL` - Pre-Authenticated Request (PAR) URL for your OCI bucket/folder
  - Example: `https://objectstorage.us-phoenix-1.oraclecloud.com/p/.../n/.../b/.../o/`
- `OCI_PAR_FOLDER` - (Optional) Folder name within the bucket. If PAR URL already includes folder, leave this empty

### Creating a PAR URL in OCI

1. Log in to OCI Console
2. Navigate to Object Storage → Bucket
3. Click on your bucket
4. Click "Create Pre-Authenticated Request"
5. Choose "Write" or "Read/Write" access
6. Set the name/prefix (e.g., `BadmintonScoring/`)
7. Set expiration time
8. Copy the generated PAR URL
9. Set it as `OCI_PAR_URL` environment variable

**Note**: The PAR URL should end with `/o/` or similar. The folder name will be appended to this URL.

### OCI API Endpoints

Additional endpoints for manual OCI operations (all require organiser or admin role):

- `GET /api/oci/status` - Check if OCI is configured
- `POST /api/oci/ensure-folder` - Ensure folder exists in OCI bucket
- `POST /api/oci/save-json` - Save JSON data to OCI
- `GET /api/oci/load-json` - Load JSON data from OCI
- `GET /api/oci/list-files` - List files in OCI folder (limited with PAR URLs)
- `DELETE /api/oci/delete-object` - Delete object from OCI
- `POST /api/oci/backup` - Backup all app data to OCI
- `POST /api/oci/restore` - Restore all app data from OCI

### OCI Browser in Admin Interface

Admin users can browse OCI data directly from the web interface:

1. Log in as admin (`admin` / `DEFAULT_PASSWORD` from environment)
2. Navigate to **Tournament setup**
3. Click the **OCI Storage** tab
4. Use the buttons to:
   - **Refresh** - Check OCI status and list files
   - **Backup to OCI** - Backup all current data to OCI
   - **Restore from OCI** - Restore data from the latest OCI backup
   - **Download** - Download individual files from OCI
   - **Delete** - Delete individual files from OCI

### Data Sync Behavior

OCI is the single source of truth, so several servers (e.g. Azure and localhost) can share one bucket and show the same data.

- **Writes**: every change is written locally, then pushed to OCI with `If-Match` (ETag). If another server changed the object first (HTTP 412), the server re-reads it, merges record-by-record by `id` (3-way merge against the last version it saw; its own edits win on the same record) and retries.
- **Polling**: every `OCI_POLL_MS` (default 3000) each server re-reads all collections with `If-None-Match` (cheap 304s when nothing changed), merges newer data and notifies browsers over SSE.
- **Rally files**: written by the match's scorer only; other servers fetch a match's rallies when its point count differs from what they hold.
- **Startup**: loads the live collection objects from OCI; `latest/backup.json` is only used when no collection objects exist yet.
- **Not synced**: `users` stays per-server (passwords come from each server's environment). User ids must match across servers, since matches reference referee/scorer ids (the committed `data/users.json` ensures this).
- **Error Handling**: If OCI is unavailable, operations continue using local storage and are pushed when OCI is reachable again.
- **Tests**: `npm test` forces OCI off. `npm run test:sync` runs two servers against a fake OCI bucket to check sync and conflict handling.
- **Listing Limitations**: File listing is limited with PAR URLs; consider maintaining a local manifest
