# NexTrial — Offline Exhibition Setup & Operations Guide

> **Academic Research Prototype Notice**: NexTrial uses 100% synthetic participant data for academic demonstration (B.Tech Minor Project, AITR Indore, aligned to SIH PS 26046). Never enter real clinical patient identifiers.

---

## 1. Tested Prerequisites (Windows 10 / 11)

### Primary Deployment Path (Docker Desktop)
- **OS**: Windows 10 (Build 19045+) or Windows 11 (64-bit) with **WSL 2** backend enabled (`wsl --install`).
- **Docker Desktop**: v4.30+ with **Docker Compose v2** (`docker compose version`).
- **PowerShell**: Windows PowerShell 5.1+ (built into Windows). Allow local scripts in the session if restricted:
  ```powershell
  Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
  ```
- **Free Ports**: `3000` (Web UI + API proxy), `5000` (optional loopback API diagnostic port), plus `8000`/`27017` isolated inside the Docker network (or host loopback in native mode).
- **Disk Space**: ~4 GB free for Docker images + `.demo-data/` persistence.

### Secondary Native Windows Path (No Docker Required)
Used automatically by `.\scripts\start-demo.ps1` when Docker Desktop is not installed or not running:
- **Node.js**: v20+ (`node -v` tested on v22.x / v20.x)
- **Python**: 3.11+ (`python --version`) with `ml-service/requirements.txt` installed (or offline-installed via `offline-bundle\install-native-offline.ps1`)
- **Database**: Embedded local `mongod` via `mongodb-memory-server` (WiredTiger persistent storage in `.demo-data\mongo\`, zero external DB installer required)

---

## 2. Preparing Offline Exhibition Package (Before Exhibition Day, While Online)

### Option A — Export Docker Images (`nextrial-images.tar`)
On a laptop with Docker Desktop and internet access:
```powershell
.\scripts\export-images.ps1
```
This pulls `mongo:7.0`, builds `nextrial-ml:exhibition`, `nextrial-api:exhibition`, and `nextrial-web:exhibition`, exports them into `nextrial-images.tar`, and verifies `manifest.json` inside the archive. Copy the repository folder + `nextrial-images.tar` to USB drives for each exhibition laptop.

### Option B — Prepare Native Offline Bundle (`offline-bundle\`)
If any exhibition laptop does not have Docker Desktop installed:
```powershell
.\scripts\prepare-offline-bundle.ps1
```
This builds `client\dist`, copies `ml-service\artifacts` and `demo_cohort_v1.csv`, downloads all Python wheels into `offline-bundle\wheels\`, and generates `offline-bundle\install-native-offline.ps1` for offline `pip install --no-index` on target Windows laptops.

---

## 3. Importing Offline Images on Target Laptops (Wi-Fi Off)

### Docker Path
1. Start **Docker Desktop** and wait until the engine shows running.
2. Copy `nextrial-images.tar` into the root of `NexTrial\`.
3. Import all 4 images with zero internet pulls:
   ```powershell
   .\scripts\import-images.ps1
   ```

### Native Path
1. Ensure Node.js and Python are installed on the target Windows laptop.
2. Ensure `server\node_modules` and `client\dist` are copied with the folder, and run offline Python installation once if needed:
   ```powershell
   .\offline-bundle\install-native-offline.ps1
   ```

---

## 4. Startup Modes

### Mode A — Independent Single-Laptop Mode (Primary Exhibition Mode)
Each laptop runs its own isolated frontend, Express backend, FastAPI ML engine, and local MongoDB under `.demo-data\`:
```powershell
.\scripts\start-demo.ps1
```
- Binds strictly to `127.0.0.1:3000`.
- Seeds 3 Ayurvedic clinical trials and 300 synthetic participants **only if `.demo-data/` is empty**, preserving edits across restarts.
- Opens `http://localhost:3000` automatically (add `-NoBrowser` to skip browser launch) and saves startup logs under `logs\`.
- To force native mode even when Docker is installed: `.\scripts\start-demo.ps1 -Native`.

### Mode B — Classroom LAN Host Mode (Multi-Laptop Optional)
One laptop hosts NexTrial on the local Wi-Fi/hotspot and peers connect via IPv4:
```powershell
.\scripts\start-demo.ps1 -Lan
```
What `-Lan` configures:
- Sets `BIND_HOST=0.0.0.0` so port `3000` accepts connections from other laptops on the same subnet.
- Enables `LAN_MODE=true` in Express CORS allowlist for private RFC1918 origins.
- Auto-detects the host IPv4 address and prints `http://<LAN-IP>:3000`.

#### Windows Firewall Rule for LAN Mode
If peer laptops time out reaching `http://<LAN-IP>:3000`, run once in an **Administrator PowerShell**:
```powershell
New-NetFirewallRule -DisplayName "NexTrial Exhibition Web" -Direction Inbound -LocalPort 3000 -Protocol TCP -Action Allow
```
Remember to set the Wi-Fi network profile on Windows to **Private** (not Public).

---

## 5. Shutdown, Reset & Smoke Testing

### Graceful Shutdown (Preserves Data)
```powershell
.\scripts\stop-demo.ps1
```
Stops containers or tracked native PIDs without removing `.demo-data\`.

### Reset Demo Data Back to Baseline
```powershell
.\scripts\reset-demo.ps1
```
Clears `.demo-data\` collections, re-seeds from `ml-service/data/demo_cohort_v1.csv`, calls the live ML service for fresh dropout-risk predictions, and verifies all 5 role logins.

### Full 12-Point Automated Smoke Test
```powershell
.\scripts\smoke-test.ps1
```
Checks MongoDB, ML `/health`, API `/health`, production frontend HTML (and confirms zero Google Fonts CDN links), all 5 role logins, `recruiter` `403` enforcement, live risk prediction + Visit-3 `409` gate, prediction schema, SHAP top-3 factors, dashboard risk distribution + Trial Health Score, risk card history, and temporary ML outage fallback (`"Prediction unavailable"`). Exits non-zero if any check fails.

---

## 6. Troubleshooting

| Symptom | Cause | Resolution |
| :--- | :--- | :--- |
| `Port 3000 is already in use` | Old Vite/Node/container still bound to port 3000 | Run `.\scripts\stop-demo.ps1`, or stop the PID reported by `start-demo.ps1`. |
| Docker Desktop fails to start on Windows | WSL2 disabled or virtualization off in BIOS | Run `wsl --update` in Admin PowerShell, or launch with `.\scripts\start-demo.ps1 -Native`. |
| `Prediction unavailable` shown in Risk Card | ML service stopped or >3s timeout | Expected fallback behavior! Verify ML service logs (`logs\ml.err.log` or `docker compose logs ml`) and restart via `start-demo.ps1`. |
| Blank login screen or API 502 error | Backend still starting or crashed | Check `logs\api.err.log` (native) or `docker compose logs api`; wait ~10s for MongoDB healthcheck. |
| Browser hangs loading fonts offline | Cached old pre-exhibition build | Rebuild production bundle: `cd client; $env:VITE_API_URL="/api/v1"; npm run build`. |
| Peer laptop cannot open LAN URL | Windows Firewall blocking TCP port 3000 | Run `New-NetFirewallRule -DisplayName "NexTrial Exhibition Web" -Direction Inbound -LocalPort 3000 -Protocol TCP -Action Allow`. |
