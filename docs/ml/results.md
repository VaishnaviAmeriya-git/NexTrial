# NexTrial ML Training & Evaluation Results

> **Synthetic Data Disclaimer**: Generated automatically from `ml-service/artifacts/metrics.json`. Reflects recoverability of a designed synthetic signal at Visit 3 of 8, **not real-world clinical accuracy**.

## 1. Model Selection & Calibration Decisions (Training Set Only, N = 1600)

| Candidate | 5-Fold CV ROC-AUC (Mean +/- Std) | Selected? | Rule |
| --- | --- | --- | --- |
| **Presented RF** (`300 / depth 10 / leaf 5 / balanced_subsample`) | 0.7682 +/- 0.0323 | Yes | Baseline RF config from Presentation 2 |
| **RandomizedSearchCV RF** (`30 iters`) | 0.7769 +/- 0.0301 | No | Adopted only if mean > presented mean + 1 std (0.8005) |

- **Calibration Decision**: Uncalibrated 5-fold CV Brier = `0.1603`; Sigmoid Calibrated 5-fold CV Brier = `0.1422` -> **Applied calibration**: `True`.
- **Train-CV Optimal F1 Threshold**: `0.30` (CV F1 = `0.5714`).

## 2. Baseline Comparison (Held-Out Test Set, N = 400)

*(Positive class prevalence = 0.2495)*

| Model | CV ROC-AUC | Test ROC-AUC | Test PR-AUC | Test Brier | Test F1 (@0.50) |
| --- | ---: | ---: | ---: | ---: | ---: |
| DummyClassifier (majority) | 0.5000 | 0.5000 | 0.2500 | 0.2500 | 0.0000 |
| LogisticRegression (scaled + balanced) | 0.7574 | 0.7957 | 0.6330 | 0.1782 | 0.5657 |
| DecisionTreeClassifier (depth 4, balanced) | 0.7295 | 0.6465 | 0.4773 | 0.2015 | 0.5025 |
| Final Random Forest (v1.0-rf) | 0.7682 | 0.7641 | 0.5938 | 0.1477 | 0.4444 |

## 3. Threshold Sensitivity on Held-Out Test Set

| Operating Threshold | Precision | Recall | F1 | Confusion Matrix `[[TN, FP], [FN, TP]]` |
| --- | ---: | ---: | ---: | --- |
| **Train-CV Optimal F1 (`0.30`)** | 0.5354 | 0.5300 | 0.5327 | `[[254, 46], [47, 53]]` |
| **Default (`0.50`)** | 0.7273 | 0.3200 | 0.4444 | `[[288, 12], [68, 32]]` |
| **High-Risk Band (`0.60`)** | 0.8182 | 0.2700 | 0.4060 | `[[294, 6], [73, 27]]` |

## 4. Repeated 5x5 Stratified Cross-Validation (All 2,000 Rows)

- **ROC-AUC (25 folds)**: `0.7637 +/- 0.0267`
- **PR-AUC (25 folds)**: `0.6089 +/- 0.0424`
- **Brier Score (25 folds)**: `0.1442 +/- 0.0068`

## 5. Observed Dropout Rate by Risk Band (Test Set)

| Band | Rule | Count | Dropouts | Observed Dropout Rate |
| --- | --- | ---: | ---: | ---: |
| Low | `p < 0.30` | 301 | 47 | 15.61% |
| Medium | `0.30 <= p < 0.60` | 66 | 26 | 39.39% |
| High | `p >= 0.60` | 33 | 27 | 81.82% |

## 6. Global Feature Importance & Negative-Control Check

| Feature | Causal Role | RF Impurity Importance | Test Permutation Importance (ROC-AUC, 30 repeats) | 95% Interval |
| --- | --- | ---: | ---: | --- |
| `visit_compliance_pct` | Clinical/adherence feature | 0.3396 | 0.0875 | [0.0421, 0.1330] |
| `missed_visits` | Clinical/adherence feature | 0.1750 | 0.0399 | [0.0123, 0.0676] |
| `age` | Clinical/adherence feature | 0.1412 | 0.0127 | [-0.0050, 0.0304] |
| `ae_max_severity` | Clinical/adherence feature | 0.0360 | 0.0106 | [-0.0032, 0.0244] |
| `ae_count` | Clinical/adherence feature | 0.0310 | 0.0075 | [-0.0043, 0.0192] |
| `distance_km` | Clinical/adherence feature | 0.1357 | 0.0054 | [-0.0141, 0.0248] |
| `gender` | Clinical/adherence feature | 0.0295 | 0.0038 | [-0.0088, 0.0164] |
| `dosha` | Negative control | 0.0401 | -0.0039 | [-0.0120, 0.0042] |
| `prakriti` | Negative control | 0.0718 | -0.0042 | [-0.0157, 0.0073] |

**Negative-Control Check Passed**: `True` — Negative controls prakriti (-0.00419) and dosha (-0.00389) show near-zero permutation importance compared to causal clinical features (mean 0.02727).

## 7. Diagnostic Figures (`docs/ml/figures/`)

- [Class Distribution](figures/class_distribution.png)
- [ROC Curve](figures/roc_curve.png)
- [Precision-Recall Curve](figures/pr_curve.png)
- [Confusion Matrix](figures/confusion_matrix.png)
- [Calibration Curve](figures/calibration_curve.png)
- [Permutation Feature Importance](figures/feature_importance_permutation.png)
- [SHAP Summary Plot](figures/shap_summary.png)
- [Risk Band Observed Dropout Rate](figures/risk_band_dropout_rate.png)
- [Baseline Model Comparison](figures/baseline_comparison.png)

## 8. Learning Curve (200 / 500 / 1,000 / 2,000 Training Rows)

- [Learning Curve Figure](figures/learning_curve.png)

| Training Rows | Train ROC-AUC | Validation ROC-AUC (N=600) | Validation PR-AUC | Validation Brier |
| ---: | ---: | ---: | ---: | ---: |
| 200 | 0.9242 | 0.7441 | 0.4598 | 0.1615 |
| 500 | 0.9310 | 0.7550 | 0.5194 | 0.1565 |
| 1000 | 0.9314 | 0.7550 | 0.5325 | 0.1558 |
| 2000 | 0.9175 | 0.7604 | 0.5280 | 0.1536 |

## 9. Distribution-Shift Robustness Check (synthetic shift test, not real validation)

> **Disclaimer**: `synthetic shift test, not real validation` — 500 synthetic rows (`seed=43`), median travel distance shifted to `17.55 km`, observed dropout prevalence `30.80%`.

- **ROC-AUC**: `0.7509` | **PR-AUC**: `0.5875` | **Brier Score**: `0.1781`

| Band | Count | Dropouts | Observed Dropout Rate |
| --- | ---: | ---: | ---: |
| Low | 371 | 73 | 19.68% |
| Medium | 74 | 45 | 60.81% |
| High | 55 | 36 | 65.45% |

## 10. Held-Out Test Performance by Gender and Age Group

### By Gender

| Gender | N | Dropouts | Observed Rate | Mean Pred Prob | ROC-AUC | PR-AUC | Brier |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F | 194 | 46 | 23.71% | 21.25% | 0.8082 | 0.6300 | 0.1359 |
| M | 198 | 52 | 26.26% | 27.80% | 0.7243 | 0.5864 | 0.1585 |
| Other | 8 | 2 | 25.00% | 14.59% | 0.9167 | 0.8333 | 0.1679 |

### By Age Group

| Age Group | N | Dropouts | Observed Rate | Mean Pred Prob | ROC-AUC | PR-AUC | Brier |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 18-35 | 70 | 18 | 25.71% | 26.40% | 0.8323 | 0.7604 | 0.1274 |
| 36-55 | 199 | 47 | 23.62% | 22.53% | 0.7588 | 0.5990 | 0.1429 |
| 56-80 | 131 | 35 | 26.72% | 26.07% | 0.7461 | 0.5300 | 0.1659 |
