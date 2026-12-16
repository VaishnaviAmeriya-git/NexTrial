# NexTrial — Teammate Windows Local Installation Guide

Welcome! This guide walks you through running your own **completely independent local copy** of NexTrial on a Windows 10/11 laptop with **zero cloud accounts, zero paid services, and zero Docker Desktop requirement**.

> **Synthetic Data & Independence Notice**: All pre-seeded trials, participants, adverse events, and ML predictions use **100% synthetic data**. Your local database lives privately inside `.team-data\mongo\` on your own laptop and is **never shared** with other teammates.

---

## 1. System Requirements
- **Operating System**: Windows 10 (64-bit, Version 2004+) or Windows 11 (64-bit)
- **RAM**: 8 GB minimum recommended (to run Vite, Node/Express, Python FastAPI + SHAP, and MongoDB smoothly)
- **Disk Space**: ~3 GB free space (for `node_modules`, Python `venv`, and local MongoDB data)
- **Shell**: Windows PowerShell 5.1 (built into Windows) or PowerShell 7

---

## 2. Required Software & Verified Versions
Install these free tools before running setup (verify versions match or exceed the minimum below):

| Software | Minimum Required | Tested On (Dev Machine) | Official Download Link |
| :--- | :--- | :--- | :--- |
| **Git for Windows** | `2.30+` | `2.55.0` | https://git-scm.com/download/win |
| **Node.js (includes npm)** | `v20+ LTS` | `v24.16.0` (`npm 11.13.0`) | https://nodejs.org/ |
| **Python (64-bit)** | `3.11+` *(check "Add python.exe to PATH" during install)* | `3.14.5` | https://www.python.org/downloads/windows/ |
| **MongoDB Community Server** *(Recommended)* | `7.0+` | Embedded `dev-db.js` / `mongod 7.x` | https://www.mongodb.com/try/download/community |

> **About MongoDB Installation**: Installing **MongoDB Community Server (Free MSI)** is recommended, OR you may skip installing MongoDB manually — NexTrial includes a built-in local persistent WiredTiger runner (`server/src/dev-db.js`) that stores your database inside `.team-data\mongo\`.

---

## 3. Clone the Repository from GitHub
Open **PowerShell** in the folder where you keep projects (for example `Desktop` or `Documents\Projects`):

```powershell
git clone https://github.com/VaishnaviAmeriya-git/NexTrial.git
cd NexTrial
```

*(If your team is testing a specific feature branch before merge, switch to it cleanly; otherwise stay on `main`.)*

---

## 4. First-Time Installation (One-Time Setup)
Allow local PowerShell scripts in your current terminal window and run the automated setup script:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\scripts\setup-team-windows.ps1
```

**What `setup-team-windows.ps1` does safely:**
1. Verifies Windows version and folder write permissions (never changes system security settings).
2. Checks Git, Node.js (`>= v20`), npm, Python (`>= 3.11`), and MongoDB availability (prints exact instructions if anything is missing; never silently installs system programs).
3. Creates a project-local Python virtual environment at `ml-service\venv\` and installs `ml-service\requirements.txt`.
4. Installs npm dependencies in `server\` and `client\`.
5. Generates your private `.env` file from `.env.example` with fresh random local JWT and internal ML secrets (configured strictly for `127.0.0.1` — never cloud or Atlas). Re-running setup **never** overwrites your `.env`.
6. Verifies the trained Random Forest `model.pkl` (`v1.0-rf`) matches its SHA-256 checksum in `ml-service\artifacts\model.sha256`.
7. Prepares your isolated database folder `.team-data\mongo\` (never deletes existing data).

---

## 5. Starting & Using NexTrial Locally
Run this command whenever you want to work on NexTrial:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\scripts\start-team-demo.ps1
```

Startup runs services in strict dependency order:
1. Local MongoDB (`.team-data\mongo\` on `127.0.0.1:27017`)
2. FastAPI ML Inference Service (`127.0.0.1:8000/health`)
3. Express Backend API (`127.0.0.1:5000/api/v1/health`)
4. Initial synthetic database seed (`seed.js --if-empty` — runs **only** when your database is empty)
5. Vite Frontend UI (`http://localhost:3000`)

---

## 6. Local Application URL & Evaluator Login
- **Open in Browser**: `http://localhost:3000`
- Local team mode sets `VITE_DEMO_MODE=true` so the Login screen provides one-click **Demo Mode Shortcuts** for all **8 roles**:
  - `admin`, `pi`, `coordinator`, `investigator`, `recruiter`, `iec_member`, `pv_officer`, `dsmb`
- Check your terminal printout after `start-team-demo.ps1` completes (or click a shortcut button on the Login page) to sign in. You can also test public user **Register -> Admin User Management Approval** locally!

---

## 7. Independent Per-Laptop Databases Explained
- Every teammate runs their **own isolated MongoDB database** inside `NexTrial\.team-data\mongo\`.
- Creating trials, registering new users, approving pending accounts, logging adverse events, or computing ML predictions on **Laptop A** will **not** appear on **Laptop B** and will never interfere with any cloud database or teammate's tests.
- Logs from your local runs stay privately under `logs\team\`.

---

## 8. Stopping NexTrial Safely
Run the dedicated stop script:

```powershell
.\scripts\stop-team-demo.ps1
```

- Uses exact PID + process-command-line signatures stored in `.pids\team\*.json` so **only** NexTrial processes started by `start-team-demo.ps1` are stopped.
- Never kills unrelated Node.js scripts, Python notebooks, or system MongoDB services.
- **Preserves `.team-data\mongo\`** completely intact.

---

## 9. Restarting Without Losing Data
Simply run `.\scripts\start-team-demo.ps1` again. Because startup runs `seed.js --if-empty`, any trials, registered accounts, consent forms, visits, or risk predictions you added earlier are automatically preserved.

*(If you ever intentionally want a fresh synthetic baseline, stop services first and follow your local reset workflow, or run `.\scripts\reset-demo.ps1` only after understanding it resets DB collections back to the 300-participant seed.)*

---

## 10. Backing Up & Restoring Your Local Data
> **Important WiredTiger Rule**: **Never copy `.team-data\mongo\` files while MongoDB is running**, as live WiredTiger database files can become inconsistent. Always stop NexTrial first!

### Cold Backup (Safe)
1. Stop all NexTrial services:
   ```powershell
   .\scripts\stop-team-demo.ps1
   ```
2. Copy the stopped folder to a backup location:
   ```powershell
   Copy-Item -Path .team-data\mongo -Destination ..\NexTrial-DB-Backup-$(Get-Date -Format yyyyMMdd-HHmm) -Recurse
   ```

### Restore from Backup
1. Stop all NexTrial services: `.\scripts\stop-team-demo.ps1`.
2. Replace `.team-data\mongo` with your backup copy.
3. Start NexTrial again: `.\scripts\start-team-demo.ps1`.

---

## 11. Updating Safely from GitHub
Before pulling updates from GitHub:
1. Stop local services: `.\scripts\stop-team-demo.ps1`
2. Pull latest `main`:
   ```powershell
   git pull origin main
   ```
3. Re-run repeatable setup so any new npm/Python packages are installed (your `.env` and `.team-data\mongo\` remain untouched):
   ```powershell
   .\scripts\setup-team-windows.ps1
   ```

---

## 12. Security Guidance for Credentials & `.env`
- **Never commit `.env`, `.team-data\`, `.demo-data\`, or `logs\`** to GitHub (all are excluded in `.gitignore`).
- Never paste your `.env` secrets, database URIs, or custom passwords into chat or GitHub Issues.
- When transitioning away from demo/local work or testing strict production behavior, change default seeded passwords or set `VITE_DEMO_MODE=false` in `.env`.

---

## 13. Troubleshooting Common Issues
| Problem | Likely Cause | Fix |
| :--- | :--- | :--- |
| `Port 3000 / 5000 / 8000 / 27017 already in use` | Previous NexTrial run or another local app is bound to the port | Run `.\scripts\stop-team-demo.ps1` (or `.\scripts\stop-demo.ps1` if exhibition mode is running), or stop the PID listed in the error message. |
| `Running scripts is disabled on this system` | Windows PowerShell default execution policy | Run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in the same PowerShell window first. |
| `Python not found` or `Node v20+ required` | Missing or unchecked PATH during installer | Re-run the installer with **Add to PATH** checked, close PowerShell, open a new PowerShell window, and rerun `setup-team-windows.ps1`. |
| `Prediction unavailable` in Participant Risk Card | ML FastAPI service stopped or slow startup | Check `logs\team\team-ml.err.log`, restart via `stop-team-demo.ps1` then `start-team-demo.ps1`. Clinical entry continues safely. |
| `vite` or `npm ci` errors after `git pull` | Updated dependencies in `package.json` | Re-run `.\scripts\setup-team-windows.ps1 -ForceReinstallDeps`. |

---

## 14. Offline-Use Limitations
- **Internet IS required during first-time setup** (`.\scripts\setup-team-windows.ps1`) so `npm` and `pip` can download Node.js and Python packages (and MongoDB binary if using embedded `dev-db.js` without MongoDB Community Server pre-installed).
- **After setup succeeds**, NexTrial runs **100% locally on your laptop without internet connectivity** (`start-team-demo.ps1` serves local fonts/SVG assets, Express API, FastAPI ML `v1.0-rf`, and local MongoDB).
