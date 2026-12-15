# NexTrial — Five-Minute Exhibition Demo Script

> **Duration**: 5 minutes (`0:00 – 5:00`)  
> **Setup before presenters begin**: Run `.\scripts\start-demo.ps1`, verify `http://localhost:3000` is open on the Login screen, and keep the persistent `"Prototype - synthetic data"` notice bar visible.

---

### `0:00 – 0:45` | Part 1 — Patient Recruiter Screens a Participant
- **Log in**: Click **Recruiter** (`recruiter@nextrial.org` / `Recruiter@NexTrial2026!`) on the Login screen.
- **Show**:
  - Point out the role-restricted left sidebar (only Recruitment/Participants workflows, no Admin/Audit/ML tabs).
  - Open **NT-KNEE-01** (*Yogaraja Guggulu in Knee Osteoarthritis*) -> **Participants** tab -> **Screen / Register Participant**.
  - Register a synthetic screened volunteer (e.g., age `54`, sex `Female`, distance `38 km`, baseline Prakriti `Vata-Pitta`).
  - Show that Recruiter cannot run ML risk scoring or access audit logs (API returns `403 Forbidden`).
- **Log out** from the top utility bar.

---

### `0:45 – 1:30` | Part 2 — Research Coordinator Registers Consent & Visits
- **Log in**: Click **Coordinator** (`coordinator@nextrial.org` / `Coordinator@NexTrial2026!`).
- **Show**:
  - Open an existing enrolled participant in **NT-KNEE-01** (or advance the newly screened subject through **Consent** -> **Generate 8-Visit Schedule**).
  - Open the **Visits** section: highlight the 8-visit Ayurvedic protocol schedule with compliance windows (`±3 days` around Day 28 Visit 3).
  - Mark a scheduled visit as **Completed** or **Missed** (explain how Visit 3 is the prediction trigger point and how attempting risk prediction *before* Visit 3 returns an informative HTTP `409` protocol gate).
- **Log out**.

---

### `1:30 – 2:15` | Part 3 — Investigator Records Ayurveda Clinical Profile & Adverse Event
- **Log in**: Click **Investigator** (`investigator@nextrial.org` / `Investigator@NexTrial2026!`).
- **Show**:
  - Open a participant detail page in **NT-KNEE-01** and show the **Ayurveda Profile Card** (Prakriti, Dosha imbalance, Ayurvedic diagnosis *Sandhivata*, formulation & dosage).
  - Navigate to **Adverse Events** -> create/view an Adverse Event with WHO-UMC causality (`Possible` / `Probable`), severity (`Mild` / `Moderate` / `Severe`), and seriousness check.
  - Explain how up-to-Visit-3 AE count and max severity automatically feed the ML risk features alongside visit compliance and travel distance.
- **Log out**.

---

### `2:15 – 3:45` | Part 4 — Principal Investigator Views Dashboard & Participant Risk Card
- **Log in**: Click **Principal Investigator** (`pi@nextrial.org` / `PrincipalInv@NexTrial2026!`).
- **Show Dashboard (`http://localhost:3000/`)**:
  - **Trial Health Score (THS)** semicircle gauge + **5-part breakdown** (`25% E + 25% R + 20% C + 15% S + 15% Q`) computed dynamically from MongoDB.
  - **Dropout Risk Distribution** (`Low`, `Medium`, `High`) and **Participant Trends** charts across the 300 seeded synthetic participants.
- **Show Risk Card**:
  - Open **At-Risk Worklist** (High-risk participants prioritized first) -> click into a High-risk participant detail page.
  - Walk through the **AI Dropout Risk Card**: predicted probability percentage, Risk Band badge (`High >= 0.60`), **Top-3 plain-language SHAP factors** (e.g., travel distance in km, missed visits up to Visit 3, adverse-event severity), and actionable coordinator follow-up suggestions.
  - Highlight the mandatory disclaimer footer: *"Decision support only. Not a clinical decision. Synthetic data."*
- **Log out**.

---

### `3:45 – 4:30` | Part 5 — Administrator Views Hash-Chained Audit Log & System Integrity
- **Log in**: Click **Admin** (`admin@nextrial.org` / `Admin@NexTrial2026!`).
- **Show**:
  - Open **Admin Portal** -> **Users & Roles** (show all role accounts and RBAC separation).
  - Open **Audit Log** -> show recent immutable entries from today's demo actions (participant screening, visit update, AE entry, ML risk prediction), complete with who/what/when/IP and SHA-256 `hash` + **Verify Hash Chain** check.
  - Open **ML Model Card** tab showing live metadata from `/api/v1/ml/model-info` (`v1.0-rf`, ROC-AUC, synthetic-data limitation).

---

### `4:30 – 5:00` | Part 6 — ML Explainability & Offline Architecture Summary
- **Key talking points**:
  1. **Genuine Visit-3 ML Pipeline**: Trained on `N=2000` synthetic participants (`seed=42`) with `N=300` separate `demo_cohort_v1.csv` (`seed=7`) for the demo DB — zero label leakage beyond Visit 3.
  2. **Negative Controls**: *Prakriti* and *Dosha* are included as negative-control clinical features and verified to have near-zero permutation importance (`-0.0042` / `-0.0039`), proving the model relies on genuine behavioral/safety signals rather than demographic artifacts.
  3. **Fault-Tolerant & 100% Offline**: Runs entirely offline on Windows laptops (local MongoDB + Express API + FastAPI Random Forest + production React build on port `3000`). If the ML microservice goes down or exceeds 3 seconds, NexTrial shows `"Prediction unavailable"` and clinical data capture continues uninterrupted.
