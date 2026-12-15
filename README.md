# NexTrial: AI-Enabled CTMS for Ayurvedic Clinical Research

[![SIH Problem Statement](https://img.shields.io/badge/SIH%20PS-26046-blue.svg)](https://www.sih.gov.in/)
[![Architecture](https://img.shields.io/badge/Architecture-Microservices%20Docker-brightgreen.svg)]()
[![Design System](https://img.shields.io/badge/Design-GIGW--inspired%20WCAG%202.1%20AA-orange.svg)]()
[![Data Guarantee](https://img.shields.io/badge/Data-100%25%20Synthetic-lightgrey.svg)]()

> **Notice**: NexTrial is an academic research prototype developed as a B.Tech Minor Project (AITR Indore) aligned with Smart India Hackathon (SIH) PS 26046 (*AIIA Clinical Trials Dashboard*). **All data is synthetic.** This system is not an official Government of India portal or accredited medical device.

---

## 1. System Overview

NexTrial is a full-stack, AI-enabled Clinical Trial Management System (CTMS) purpose-built for Ayurvedic clinical research. It solves critical operational bottlenecks in traditional medicine clinical studies:
- **Ayurveda-Specific Clinical Profiling**: Capture of baseline Prakriti, Dosha imbalances (Vriddhi/Kshaya), classical formulations, and Ayurvedic treatment procedures.
- **Explainable Participant Dropout Prediction**: Tree-based Random Forest model with per-participant SHAP TreeExplainer attribution providing coordinators with early warning after Visit 3 of 8.
- **Trial Health Score (THS)**: Continuous 100-point composite score evaluating Enrollment (E), Retention (R), Compliance (C), Safety (S), and Data Quality (Q).
- **Safety Clocks & Pharmacovigilance**: 24-hour SAE initial reporting clocks, 14-day detailed reporting deadlines, WHO-UMC causality assessment, and demo MedDRA coding dictionaries.
- **Regulatory Timeline Tracking**: CTRI registration validation and Institutional Ethics Committee (IEC) expiry alert triggers.
- **Interoperability**: FHIR R4 JSON Bundle export and CDISC/SDTM-inspired CSV archives (DM, AE, EX, and custom AY domain).

---

## 2. Monorepo Architecture

```
NexTrial/
├── docker-compose.yml       # 4-container orchestration (web, api, ml, mongo)
├── .env.example             # Complete environment configuration template
├── README.md                # System documentation & runbook
├── docs/
│   ├── openapi.yaml         # Complete OpenAPI 3.0.3 specification
│   ├── api-contract.md      # API envelopes, RBAC matrix, and error schemas
│   ├── design-system.md     # GIGW-inspired UI tokens, typography, and accessibility
│   ├── DECISIONS.md         # Architecture and implementation decisions log
│   └── demo-walkthrough.md  # 90-second screen-recording evaluator clickpath
├── client/                  # React 18 + Vite + Tailwind CSS + Recharts
├── server/                  # Node.js 20+ + Express + Mongoose + Zod
└── ml-service/              # Python 3.11+ + FastAPI + scikit-learn + SHAP
```

---

## 3. Offline Exhibition Startup (Windows PowerShell)

NexTrial supports **two zero-internet offline modes** on Windows (`http://localhost:3000`):
1. **Docker Compose Mode** (automatic when Docker Desktop is running): orchestrates `mongo`, `ml`, `api`, and production `web` (Nginx), persisting database state to `.demo-data/mongo/`.
2. **Native Windows Production Mode** (automatic fallback if Docker Desktop is unavailable, or explicit with `-Native`): runs embedded MongoDB (`server/src/dev-db.js` -> `.demo-data/mongo/`), FastAPI ML (`uvicorn`), Express API (`NODE_ENV=production`), and `scripts/web-server.js` serving built `client/dist/` on port `3000`.

### Exhibition PowerShell Commands
```powershell
# 1. Start independent offline mode (localhost:3000; seeds only if DB is empty)
.\scripts\start-demo.ps1

# 2. Start LAN exhibition host mode (binds 0.0.0.0:3000 & prints host IPv4 URL)
.\scripts\start-demo.ps1 -Lan

# 3. Run full 12-point automated verification (including live SHAP & ML-down fallback)
.\scripts\smoke-test.ps1

# 4. Reset demo database deterministically from demo_cohort_v1.csv + live ML
.\scripts\reset-demo.ps1

# 5. Stop containers/processes cleanly while preserving .demo-data/
.\scripts\stop-demo.ps1

# 6. Export / import Docker images for offline multi-laptop transfer (Docker hosts)
.\scripts\export-images.ps1
.\scripts\import-images.ps1

# 7. Secondary native offline bundle (Python wheels + built client/dist + artifacts)
.\scripts\prepare-offline-bundle.ps1
```

See [docs/DEMO_SETUP.md](docs/DEMO_SETUP.md) for prerequisite versions, Windows Firewall LAN rules, and troubleshooting, and [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) for the 5-minute presentation script.

### Service Endpoints
| Service | Container / Process | URL / Binding | Description |
| :--- | :--- | :--- | :--- |
| **Frontend Web (Entrypoint)** | `nextrial-web` | [http://localhost:3000](http://localhost:3000) | Built React SPA + `/api/v1` reverse proxy |
| **API Health** | `nextrial-api` | [http://localhost:3000/api/v1/health](http://localhost:3000/api/v1/health) | Express REST API (proxied through port 3000) |
| **ML Microservice** | `nextrial-ml` | Internal only (`8000`) | FastAPI Random Forest + SHAP risk engine |
| **Database** | `nextrial-mongo` | Internal / `127.0.0.1:27017` | MongoDB 7.0 persisted under `.demo-data/mongo/` |

---

## 4. Local Development (Without Docker) & Retraining

You can also run all services directly on your host machine (verified on Windows PowerShell & Linux/macOS):

### 1. Regenerate Synthetic Dataset & Retrain ML Model
```powershell
cd ml-service
python -m pip install -r requirements.txt

# Regenerate frozen synthetic datasets (N=2000 main + N=300 demo cohort) & verify SHA-256 determinism
python src/generate_dataset.py --verify-reproducibility

# Train & evaluate Random Forest + Sigmoid calibration + SHAP + 9 figures + docs
python -m src.train

# Run Python ML & API contract tests
python -m pytest tests/test_ml_pipeline.py -v

# Start internal FastAPI ML microservice (set ML_INTERNAL_KEY to match .env)
$env:ML_INTERNAL_KEY="nextrial-internal-ml-dev-key-change-me"
uvicorn src.api:app --host 127.0.0.1 --port 8000
```

### 2. API Server (Node Express) & Database Seed
```powershell
cd server
npm install
node src/dev-db.js   # (Terminal A) Starts persistent local MongoDB 7 on port 27017 (.db-data/)
npm run seed         # Seeds 8 role users, 3 trials, 300 participants from demo_cohort_v1.csv + live ML predictions
npm run dev          # Boots API on http://localhost:5000
npm test             # Runs Jest + Supertest integration, RBAC, parity, and audit-hash tests
```

### 3. Frontend (React Vite)
```powershell
cd client
npm install
npm run dev      # Boots on http://localhost:3000
```

---

## 5. Seed Users & Role Credentials

Run `npm run seed` in the `server` directory to populate synthetic test accounts:

| Role | Email | Password | Scope & Permissions |
| :--- | :--- | :--- | :--- |
| **Admin** | `admin@nextrial.org` | `Admin@NexTrial2026!` | User management, settings, audit logs, aggregate risk counts |
| **Principal Investigator (`pi`)** | `pi@nextrial.org` | `PrincipalInv@NexTrial2026!` | Create/manage trials, status approval, risk & batch refresh, model info |
| **Coordinator** | `coordinator@nextrial.org` | `Coordinator@NexTrial2026!` | Participant intake, consent, visit tracking, risk & batch refresh |
| **Investigator** | `investigator@nextrial.org` | `Investigator@NexTrial2026!` | Ayurveda data, AE entry/causality, per-participant risk explanations |
| **Recruiter** | `recruiter@nextrial.org` | `Recruiter@NexTrial2026!` | Screen & recruit participants only (`403` on risk, AE, and trial edits) |
| **PV Officer** | `pvofficer@nextrial.org` | `PVOfficer@NexTrial2026!` | MedDRA/Ayurvedic AE coding, SAE 24h reporting clocks |
| **IEC Member** | `iec@nextrial.org` | `IECMember@NexTrial2026!` | Ethics review, approval validity tracking, renewal alerts |
| **DSMB** | `dsmb@nextrial.org` | `DSMBReviewer@NexTrial2026!` | Read-only aggregate safety signals and Trial Health Score |
