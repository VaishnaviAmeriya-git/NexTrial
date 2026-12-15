# Model Card — NexTrial Participant Dropout Risk Predictor

> [!WARNING]
> **Synthetic Data & Clinical Scope Limitation**: This model was trained exclusively on a **synthetic dataset** (`synthetic_dropout_v1.csv`, N = 2000). All metrics quantify how well the pipeline recovers a **designed synthetic statistical signal** — they do **NOT** represent real-world clinical trial accuracy. Intended use is **decision support and coordinator alerting only**, not clinical decision-making.

## 1. Model Metadata & Provenance

| Field | Value |
| --- | --- |
| **Model Version** | `v1.0-rf` |
| **Trained At (UTC)** | `2026-12-15T06:59:42.652571+00:00` |
| **Algorithm Selected** | RandomForestClassifier (300 trees, max_depth=10, min_samples_leaf=5, balanced_subsample) + Sigmoid Calibration |
| **Frozen Generator Commit** | `3bffa3cfda56ca5f0fa9ec87d1c192cd4e76dee6` |
| **Training Code Git Hash** | `3bffa3cfda56ca5f0fa9ec87d1c192cd4e76dee6` |
| **Dataset SHA-256** | `e2c6a0f319e9da0c911e71404453ebd7c4123a7695e327ed854b1a11e4fe538e` |
| **Model Artifact SHA-256 (`model.pkl`)** | `803764c0a56efee454a3c793288d8d2edd8f727630399f6431ba834499be73ae` |
| **Python / scikit-learn** | `Python 3.14.5` / `scikit-learn 1.9.1` |
| **pandas / numpy / shap** | `pandas 2.3.3` / `numpy 2.3.3` / `shap 0.54.1` |

## 2. Intended Use & Prediction Boundary

- **Prediction Point**: Fixed strictly at **Visit 3 of 8** (approx. Day 28).
- **Target Variable**: `dropped_out` (1 if participant withdraws or is lost to follow-up prior to completing Visit 8).
- **Input Features (9 raw features, zero post-Visit-3 leakage)**:
  - Numeric: `age`, `distance_km`, `missed_visits`, `visit_compliance_pct`, `ae_count`, `ae_max_severity`
  - Categorical (one-hot encoded): `gender`, `prakriti` (negative control), `dosha` (negative control)
- **Identifiers Excluded**: Direct patient identifiers, trial IDs, and free-text notes are never sent to the ML service.

## 3. Risk Bands (`config/thresholds.yaml`)

| Band | Probability Range | Test Count | Observed Dropout Rate | Operational Action |
| --- | --- | ---: | ---: | --- |
| **Low** | `p < 0.30` | 301 | 15.61% | Standard protocol visit schedule |
| **Medium** | `0.30 <= p < 0.60` | 66 | 39.39% | Proactive reminder call 48h pre-visit and transit check |
| **High** | `p >= 0.60` | 33 | 81.82% | Immediate coordinator outreach, travel support / home visit review |

## 4. Headline Evaluation Metrics (Held-Out Test Set, N = 400)

*(PR-AUC prevalence baseline = 0.2495)*

| Metric | Value | 95% Bootstrap CI (1,000 resamples) |
| --- | ---: | --- |
| **ROC-AUC** | 0.7641 | [0.7099, 0.8193] |
| **PR-AUC** | 0.5938 | [0.4952, 0.6855] |
| **Brier Score** | 0.1477 | [0.1256, 0.1687] |
| **F1 @ 0.50** | 0.4444 | [0.3396, 0.5409] |

## 5. Known Limitations & Ethical Safeguards

1. **Synthetic Data Only**: Trained on `synthetic_dropout_v1.csv`; performance cannot be extrapolated to real AIIA/AYUSH patients without prospective external validation.
2. **Single Prediction Point**: Evaluates risk strictly at Visit 3 of 8; dynamic risk shifts after Visit 3 are outside model scope.
3. **Modest Sample Size**: N = 2,000 total (1,600 train / 400 test), leading to finite-sample uncertainty quantified by 95% bootstrap intervals and 5x5 repeated CV.
4. **Correlated Features Split Importance**: `missed_visits` and `visit_compliance_pct` are structurally anti-correlated (`r = -0.941`), splitting tree impurity and SHAP mass between them.
5. **Negative-Control Audit**: `prakriti` permutation importance = `-0.00419` and `dosha` permutation importance = `-0.00389` (mean causal feature permutation importance = `0.02727`).
6. **No Real-World Validation**: Not a certified medical device; all predictions carry the label *Decision support only. Not a clinical decision.*
