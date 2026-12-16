# Source-Data Verification Note — Composite Figure (Figures 6.1–6.3)

- **Generated Asset**: `docs/report_assets/Figures_6_1_to_6_3_Model_Evaluation.png` (A4 Landscape, `3507 x 2481` px at `300 DPI`)
- **Plotting Script**: `docs/report_assets/generate_figures_6_1_to_6_3.py`

## 1. Inspected Artifacts & Non-Modification Check
- Inspected `ml-service/artifacts/metrics.json`, `ml-service/artifacts/model.pkl`, `ml-service/artifacts/model.sha256`, `ml-service/data/synthetic_dropout_v1.csv`, `ml-service/src/train.py`, and existing plots (`docs/ml/figures/roc_curve.png`, `pr_curve.png`, `baseline_comparison.png`).
- Verified `model.pkl` SHA-256 (`803764c0a56efee454a3c793288d8d2edd8f727630399f6431ba834499be73ae`) and `synthetic_dropout_v1.csv` SHA-256 (`e2c6a0f319e9da0c911e71404453ebd7c4123a7695e327ed854b1a11e4fe538e`) remained completely unmodified.

## 2. Exact Verified Held-Out Test Metrics (`N = 400`, `metrics.json`)
| Model | Test ROC-AUC (`metrics.json`) | Test PR-AUC (`metrics.json`) | Notes |
| :--- | ---: | ---: | :--- |
| **Dummy Classifier** (majority) | `0.5000` | `0.2500` | Positive class test prevalence `100/400 = 25.00%` |
| **Decision Tree** (`max_depth=4`, balanced) | `0.6465` | `0.4773` | Displays as `0.647` when rounded to 3 decimals |
| **Random Forest** (`NexTrial v1.0-rf`, calibrated) | `0.7641` | `0.5938` | Loaded directly from frozen `ml-service/artifacts/model.pkl` |
| **Logistic Regression** (scaled, balanced) | `0.7957` | `0.6330` | Deterministic baseline from `train.py` (`SEED = 42`) |

## 3. Curve Coordinate Reconstruction Audit
- **Disk Check**: Individual per-row test prediction CSVs or raw `(fpr, tpr)` / `(precision, recall)` coordinate arrays were not serialized separately by `ml-service/src/train.py`.
- **Exact Reproducibility Verification**: Using the frozen dataset (`synthetic_dropout_v1.csv`, `test_size=0.20`, `stratify=y`, `random_state=42`), the unmodified trained Random Forest (`model.pkl`), and the exact deterministic `train.py` baseline pipeline definitions (`SEED=42`), recomputed test-set ROC-AUC and PR-AUC values match `ml-service/artifacts/metrics.json` to **all 4 decimal places** (`0.5000 / 0.2500`, `0.7957 / 0.6330`, `0.6465 / 0.4773`, `0.7641 / 0.5938`).
- **Prevalence Note**: Panel C plots the requested `24.95%` (`0.2495`) full-cohort dataset prevalence baseline recorded in `metrics.json["dataset"]["prevalence"]` (held-out split prevalence is `100/400 = 25.00%`).
