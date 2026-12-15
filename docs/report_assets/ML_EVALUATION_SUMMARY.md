# NexTrial — Machine Learning Evaluation Summary & Report Reference

> [!IMPORTANT]
> **Academic & Synthetic Data Integrity Notice**: All models, datasets, metrics, and figures documented below were generated from a **100% synthetic dataset** (`synthetic_dropout_v1.csv`, N = 2,000, seed = 42) because real AIIA / AYUSH clinical participant data is unavailable for this B.Tech Minor Project. Metrics quantify how accurately the pipeline recovers a **designed synthetic statistical signal** at **Visit 3 of 8**—they do **NOT** represent real-world clinical validation or certified clinical accuracy. Intended use is **academic demonstration and coordinator decision support only**.

---

## Model Identity & Provenance (Unmodified Existing Artifacts)

| Attribute | Verified Value | Source File |
| :--- | :--- | :--- |
| **Model Version** | `v1.0-rf` | `ml-service/artifacts/metrics.json` |
| **Algorithm** | `RandomForestClassifier` (300 trees, `max_depth=10`, `min_samples_leaf=5`, `class_weight="balanced_subsample"`) + Sigmoid Calibration | `ml-service/artifacts/metrics.json` |
| **Trained Timestamp (UTC)** | `2026-12-15T06:59:42.652571+00:00` | `ml-service/artifacts/metrics.json` |
| **Frozen Generator Commit** | `3bffa3cfda56ca5f0fa9ec87d1c192cd4e76dee6` | `ml-service/artifacts/metrics.json` |
| **Training Dataset SHA-256** | `e2c6a0f319e9da0c911e71404453ebd7c4123a7695e327ed854b1a11e4fe538e` | `ml-service/artifacts/metrics.json` |
| **Model Artifact SHA-256 (`model.pkl`)** | `803764c0a56efee454a3c793288d8d2edd8f727630399f6431ba834499be73ae` | `ml-service/artifacts/model.sha256` |
| **Python & Core Libraries** | Python `3.14.5`, scikit-learn `1.9.1`, pandas `2.3.3`, numpy `2.3.3`, shap `0.54.1`, joblib `1.6.0` | `ml-service/artifacts/metrics.json` |

---

## 1. Dataset Description

- **Primary Training/Evaluation Dataset**: `ml-service/data/synthetic_dropout_v1.csv` (`N = 2,000` synthetic participants, `seed = 42`).
- **Separate Demo Seeding Cohort**: `ml-service/data/demo_cohort_v1.csv` (`N = 300` rows, `seed = 7`, SHA-256 `0192aeb461bda1113452a5ad2d51e85a455acf0efc840226de7b84f24a371c5d`) — never used for training; used exclusively to populate database demo participants.
- **Prediction Boundary & Leakage Prevention**: Features are extracted strictly at **Visit 3 of 8** (approx. Day 28). No post-Visit-3 visits, adverse events, or final study outcomes are included (`ml-service/data/data_dictionary.md`, `ml-service/artifacts/feature_schema.json`).
- **Target Variable (`dropped_out`)**: Binary (`1` if participant withdrew or was lost to follow-up prior to Visit 8; `0` otherwise).
  - **Retained (`0`)**: `1,501` participants (**75.05%**) on `N = 2,000` (`docs/ml/generator_report.md`).
  - **Dropped Out (`1`)**: `499` participants (**24.95%**) on `N = 2,000` (`ml-service/artifacts/metrics.json`, `docs/ml/generator_report.md`).
  - **Held-Out Test Set (`N = 400`) Class Breakdown** (derived directly from stored confusion matrix sums in `metrics.json`): `300` Retained (**75.00%**) and `100` Dropped Out (**25.00%**).

### Latent Data-Generating Process (`ml-service/config/generator.yaml` & `docs/ml/generator_report.md`)
Dropout risk increases with residence distance (`distance_km`, coefficient `+0.022`), early missed visits (`missed_visits`, `+0.90`), lower visit compliance (`visit_compliance_pct`, `-0.024`), higher adverse-event count (`ae_count`, `+0.15`), higher AE severity (`ae_max_severity`, `+0.50`), and a U-shaped age deviation around `48` years (`+0.35`). Classes are intentionally non-separable via an unmeasured latent engagement variable (`-0.65`), Gaussian noise (`std = 0.50`), and a `5%` random label-flip rate. **Ayurvedic `prakriti` and `dosha` have coefficient `0.0`** as negative-control features.

### Input Features (9 Raw Model Features; Identifiers Excluded)

| Feature | Type | Range / Categories | Summary Stats (`N = 2,000`, `generator_report.md`) | Role |
| :--- | :--- | :--- | :--- | :--- |
| `age` | Numeric | `[18.0, 80.0]` yrs | Mean `48.21 ± 13.64`, Median `48.2` | U-shaped demographic signal |
| `gender` | Categorical | `M` (~48%), `F` (~50%), `Other` (~2%) | One-hot encoded | Demographic attribute |
| `distance_km` | Numeric | `[0.5, 250.0]` km | Mean `16.95 ± 16.91`, Median `11.4` | Travel burden signal |
| `prakriti` | Categorical | 7 Ayurvedic constitutions | `Vata`, `Pitta`, `Kapha`, `Vata-Pitta`, `Pitta-Kapha`, `Vata-Kapha`, `Sama` | **Negative control (`coeff = 0.0`)** |
| `dosha` | Categorical | `Vata`, `Pitta`, `Kapha` | ~60% correlated with dominant Prakriti | **Negative control (`coeff = 0.0`)** |
| `missed_visits` | Integer | `{0, 1, 2, 3}` (Visits 1–3) | Mean `0.464 ± 0.694`, Median `0.0` | Adherence predictor (`r = -0.941` with compliance) |
| `visit_compliance_pct` | Numeric | `[0.0, 100.0]` % | Mean `72.88 ± 22.93`, Median `80.2` | Protocol task completion within Visits 1–3 |
| `ae_count` | Integer | `>= 0` (up to Visit 3) | Mean `0.678 ± 0.819`, Max `5.0` | Early safety burden (`r = 0.695` with max severity) |
| `ae_max_severity` | Integer | `{0, 1, 2, 3}` (`0` iff `ae_count = 0`) | Mean `0.749 ± 0.901`, Max `3.0` | Worst AE severity up to Visit 3 |

---

## 2. Data Preprocessing

Implemented inside a unified `sklearn.pipeline.Pipeline` (`ColumnTransformer` in `ml-service/src/train.py`, lines 104–116):
- **Categorical Encoding**: `OneHotEncoder(handle_unknown="ignore", sparse_output=False)` applied to `gender` (3 categories), `prakriti` (7 categories), and `dosha` (3 categories), producing 13 binary indicator columns.
- **Numerical Handling**: `"passthrough"` for tree-based models (`RandomForestClassifier` and `DecisionTreeClassifier`, preserving interpretable clinical units in SHAP and trees); `StandardScaler()` applied strictly inside the `LogisticRegression` baseline pipeline.
- **Class Imbalance Handling**: Handled strictly through algorithmic class weighting (`class_weight="balanced_subsample"` for Random Forest, `"balanced"` for Logistic Regression and Decision Tree). **No SMOTE or artificial oversampling** was applied.
- **Leakage Guard**: Column selector passes only `RAW_FEATURES` (9 Visit-3 features); `participant_id` and `dropped_out` are excluded before pipeline fitting.

---

## 3. Model Architecture and Hyperparameters

Implemented in `ml-service/src/train.py` (lines 402–524):
- **Selected Production Architecture (`v1.0-rf`)**: Presented `RandomForestClassifier` wrapped in `CalibratedClassifierCV(method="sigmoid", cv=5)`.
- **Random Forest Hyperparameters**:
  - `n_estimators = 300`
  - `max_depth = 10`
  - `min_samples_leaf = 5`
  - `class_weight = "balanced_subsample"`
  - `random_state = 42`
- **Hyperparameter Search Comparison (`RandomizedSearchCV`, 30 iterations, 5-fold CV on train set)**:
  - Searched over `n_estimators` (`[150, 200, 300, 400, 500]`), `max_depth` (`[6, 8, 10, 12, 14, None]`), `min_samples_leaf` (`[3, 5, 8, 12]`), `max_features` (`["sqrt", "log2", 0.5, 0.7]`), and `class_weight` (`["balanced", "balanced_subsample"]`).
  - Best tuned parameters found: `n_estimators=200`, `max_depth=12`, `min_samples_leaf=12`, `max_features="sqrt"`, `class_weight="balanced_subsample"` (5-fold CV ROC-AUC `0.7769 ± 0.0301`).
  - **Selection Rule Applied**: Tuned configuration was adopted only if its CV ROC-AUC exceeded the presented configuration (`0.7682 ± 0.0323`) by more than 1 standard deviation (`0.8005`). Because `0.7769 <= 0.8005`, the presented configuration (`300 / 10 / 5 / balanced_subsample`) was retained (`metrics.json`).
- **Baseline Comparators**:
  - `DummyClassifier(strategy="most_frequent")`
  - `LogisticRegression(class_weight="balanced", max_iter=1000, random_state=42)` + `StandardScaler`
  - `DecisionTreeClassifier(max_depth=4, class_weight="balanced", random_state=42)`

---

## 4. Training and Testing Configuration

- **Data Split**: Single `train_test_split(..., test_size=0.20, stratify=y, random_state=42)` yielding **`1,600` training rows (80%)** and **`400` held-out test rows (20%)** (`train.py` lines 395–397).
- **Test-Set Discipline**: All baseline comparisons, model selection, calibration checks, and F1 threshold selection occurred strictly inside the `1,600`-row training partition. The `400`-row test set was evaluated once at the end.
- **Cross-Validation Schemes**:
  1. **Model Selection CV**: `StratifiedKFold(n_splits=5, shuffle=True, random_state=42)` on `X_train` (`N = 1,600`).
  2. **Stability Check**: `RepeatedStratifiedKFold(n_splits=5, n_repeats=5, random_state=42)` (25 folds) across all `N = 2,000` synthetic rows (`metrics.json["repeated_5x5_cv"]`).
  3. **Uncertainty Estimation**: Non-parametric bootstrap (`1,000` resamples, `seed = 42`) on the `N = 400` held-out test set for 95% confidence intervals (`metrics.json["test_bootstrap_95ci"]`).

---

## 5. Evaluation Metrics

Every metric below is taken verbatim from `ml-service/artifacts/metrics.json`.

### 5.1 Primary Held-Out Test Set & Cross-Validation Scores (`v1.0-rf`)

| Metric | Value | 95% CI / Std Dev | Split / Scope | Source File | Meaning |
| :--- | ---: | :--- | :--- | :--- | :--- |
| **Test ROC-AUC** | **0.7641** | 95% CI `[0.7099, 0.8193]` | Held-out Test (`N = 400`) | `metrics.json` | Probability that a random dropout ranks higher in predicted risk than a random retained participant. |
| **Test PR-AUC** | **0.5938** | 95% CI `[0.4952, 0.6855]` | Held-out Test (`N = 400`) | `metrics.json` | Area under Precision-Recall curve (`0.2495` positive-class prevalence baseline; >2.3x lift over random). |
| **Test Brier Score** | **0.1477** | 95% CI `[0.1256, 0.1687]` | Held-out Test (`N = 400`) | `metrics.json` | Mean squared probability error (`0` = perfect calibration, `0.25` = uninformative 50% guess). |
| **Precision (`t = 0.50`)** | **0.7273** | 95% CI `[0.5938, 0.8572]` | Held-out Test (`N = 400`) | `metrics.json` | Fraction of flagged dropouts (`p >= 0.50`) who actually dropped out. |
| **Recall (`t = 0.50`)** | **0.3200** | 95% CI `[0.2323, 0.4186]` | Held-out Test (`N = 400`) | `metrics.json` | Fraction of actual dropouts detected at the `0.50` threshold. |
| **F1-Score (`t = 0.50`)** | **0.4444** | 95% CI `[0.3396, 0.5409]` | Held-out Test (`N = 400`) | `metrics.json` | Harmonic mean of Precision and Recall at `t = 0.50`. |
| **Precision (`t = 0.30`)** | **0.5354** | — | Held-out Test (`N = 400`) | `metrics.json` | Positive predictive value at the Train-CV F1-optimal cutoff (`0.30`). |
| **Recall (`t = 0.30`)** | **0.5300** | — | Held-out Test (`N = 400`) | `metrics.json` | Sensitivity at `t = 0.30` (catches 53% of dropouts for proactive outreach). |
| **F1-Score (`t = 0.30`)** | **0.5327** | 95% CI `[0.4420, 0.6174]` | Held-out Test (`N = 400`) | `metrics.json` | Balanced F1-score at Train-CV optimal threshold (`CV F1 = 0.5714`). |
| **Precision (`t = 0.60`)** | **0.8182** | — | Held-out Test (`N = 400`) | `metrics.json` | High-confidence precision in the High-Risk alert band (`p >= 0.60`). |
| **Recall (`t = 0.60`)** | **0.2700** | — | Held-out Test (`N = 400`) | `metrics.json` | Proportion of all dropouts captured strictly within the High-Risk tier. |
| **F1-Score (`t = 0.60`)** | **0.4060** | — | Held-out Test (`N = 400`) | `metrics.json` | F1-score at the High-Risk intervention threshold (`t = 0.60`). |
| **Train 5-Fold CV ROC-AUC** | **0.7682** | Std `± 0.0323` | Train (`N = 1,600`) | `metrics.json` | Pre-test selection cross-validation discrimination of the presented RF model. |
| **5x5 Repeated CV ROC-AUC** | **0.7637** | Std `± 0.0267` | All Synthetic (`N = 2,000`, 25 folds) | `metrics.json` | Repeated stratified stability check across full synthetic cohort. |
| **5x5 Repeated CV PR-AUC** | **0.6089** | Std `± 0.0424` | All Synthetic (`N = 2,000`, 25 folds) | `metrics.json` | Repeated CV precision-recall stability across full cohort. |
| **5x5 Repeated CV Brier** | **0.1442** | Std `± 0.0068` | All Synthetic (`N = 2,000`, 25 folds) | `metrics.json` | Repeated CV calibration stability across full cohort. |

### 5.2 Model Benchmark Comparison (`metrics.json["baselines_and_final"]`)

| Model | 5-Fold CV ROC-AUC (Train) | Test ROC-AUC | Test PR-AUC | Test Brier | Test F1 (`@0.50`) | Source |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| `DummyClassifier` (majority) | 0.5000 | 0.5000 | 0.2500 | 0.2500 | 0.0000 | `metrics.json` |
| `DecisionTreeClassifier` (`max_depth=4`) | 0.7295 | 0.6465 | 0.4773 | 0.2015 | 0.5025 | `metrics.json` |
| `LogisticRegression` (scaled, balanced) | 0.7574 | 0.7957 | 0.6330 | 0.1782 | 0.5657 | `metrics.json` |
| **Calibrated Random Forest (`v1.0-rf`)** | **0.7682** | **0.7641** | **0.5938** | **0.1477** | **0.4444** | `metrics.json` |

> **Academic Interpretation of Linear vs. Tree Baselines**: Because the synthetic label generator is dominated by additive linear log-odds terms plus a single quadratic age term (`generator_report.md`), scaled `LogisticRegression` attains slightly higher test discrimination (`0.7957` ROC-AUC) on linear relationships, while calibrated `RandomForestClassifier` achieves the **lowest Brier calibration error (`0.1477` vs. `0.1782`)**, highest 5-fold CV ROC-AUC (`0.7682`), handles mixed clinical non-linearities cleanly, and supports native `TreeExplainer` SHAP attributions.

---

## 6. Confusion Matrix

Source: `ml-service/artifacts/metrics.json["test_metrics"]` (Held-Out Test Set, `N = 400`: `300` actual Retained, `100` actual Dropouts). Matrix format: `[[TN, FP], [FN, TP]]`.

| Operating Threshold | Use Case | True Negatives (TN) | False Positives (FP) | False Negatives (FN) | True Positives (TP) | Raw Matrix |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| **Train-CV Optimal F1 (`0.30`)** | Proactive coordinator outreach (Low vs. Medium+High boundary) | **254** | **46** | **47** | **53** | `[[254, 46], [47, 53]]` |
| **Default Classification (`0.50`)** | Balanced binary cutoff benchmark | **288** | **12** | **68** | **32** | `[[288, 12], [68, 32]]` |
| **High-Risk Escalation (`0.60`)** | High-priority alert trigger (`band = High`) | **294** | **6** | **73** | **27** | `[[294, 6], [73, 27]]` |

---

## 7. Risk Classification Analysis

Thresholds defined in `ml-service/artifacts/thresholds.yaml` and evaluated on the held-out test set (`N = 400`, `metrics.json["risk_bands"]`):

| Risk Band | Probability Rule | Test Participants (`n`) | Share of Cohort (%) | Actual Dropouts (`dropped_out = 1`) | Observed Dropout Rate | Operational Action (`model_card.md`) |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| **Low** | `p < 0.30` | **301** | **75.25%** | **47** | **15.61%** | Standard protocol visit schedule |
| **Medium** | `0.30 <= p < 0.60` | **66** | **16.50%** | **26** | **39.39%** | Proactive reminder call 48h pre-visit and transit check |
| **High** | `p >= 0.60` | **33** | **8.25%** | **27** | **81.82%** | Immediate coordinator outreach, travel support / home visit |
| **Total** | All Bands | **400** | **100.00%** | **100** | **25.00%** | Monotonic separation confirmed (`15.61%` < `39.39%` < `81.82%`) |

### Supplementary Stress Checks (`metrics.json` & `docs/ml/results.md`)
- **Synthetic Shift Robustness Test** (`seed = 43`, `n = 500`, median distance shifted to `17.55 km`, prevalence `30.80%`; *"synthetic shift test, not real validation"*): ROC-AUC `0.7509`, PR-AUC `0.5875`, Brier `0.1781`; observed dropout rate rises across Low `19.68%` (`73/371`), Medium `60.81%` (`45/74`), High `65.45%` (`36/55`).
- **Held-Out Subgroup Performance**:
  - Gender: Female (`n=194`, ROC-AUC `0.8082`, Brier `0.1359`), Male (`n=198`, ROC-AUC `0.7243`, Brier `0.1585`), Other (`n=8`, ROC-AUC `0.9167`, Brier `0.1679`).
  - Age Groups: `18–35` (`n=70`, ROC-AUC `0.8323`), `36–55` (`n=199`, ROC-AUC `0.7588`), `56–80` (`n=131`, ROC-AUC `0.7461`).

---

## 8. Feature Importance and Explainability

Source: `ml-service/artifacts/metrics.json["feature_importance"]` & `metrics.json["negative_control_check"]`. Global importance combines RF tree impurity and **30-repeat permutation importance on the `N = 400` test set** (measuring mean drop in ROC-AUC when a raw feature is randomly permuted). Individual participant explanations in FastAPI (`ml-service/src/explain.py`) use **SHAP `TreeExplainer`** returning the **top 3 drivers** in plain English (with global importance fallback if SHAP fails).

| Rank | Feature | Feature Role | RF Impurity Importance | Test Permutation Mean (30 repeats) | 95% Interval | Source |
| ---: | :--- | :--- | ---: | ---: | :--- | :--- |
| 1 | `visit_compliance_pct` | Adherence | 0.33961 | **+0.08752** | `[0.04209, 0.13296]` | `metrics.json` |
| 2 | `missed_visits` | Adherence | 0.17503 | **+0.03995** | `[0.01230, 0.06760]` | `metrics.json` |
| 3 | `age` | Demographic | 0.14116 | **+0.01271** | `[-0.00502, 0.03044]` | `metrics.json` |
| 4 | `ae_max_severity` | Safety | 0.03605 | **+0.01061** | `[-0.00315, 0.02437]` | `metrics.json` |
| 5 | `ae_count` | Safety | 0.03099 | **+0.00747** | `[-0.00429, 0.01922]` | `metrics.json` |
| 6 | `distance_km` | Logistics | 0.13569 | **+0.00536** | `[-0.01411, 0.02483]` | `metrics.json` |
| 7 | `gender` | Demographic | 0.02952 | **+0.00379** | `[-0.00883, 0.01641]` | `metrics.json` |
| 8 | `dosha` | **Negative Control** | 0.04013 | **-0.00389** | `[-0.01197, 0.00418]` | `metrics.json` |
| 9 | `prakriti` | **Negative Control** | 0.07181 | **-0.00419** | `[-0.01565, 0.00727]` | `metrics.json` |

- **Negative-Control Verification**: `negative_controls_near_zero: true`. Both `prakriti` (`-0.00419`) and `dosha` (`-0.00389`) exhibit slightly negative/zero permutation importance on held-out test data compared to causal clinical features (mean `0.02727`), confirming the model does not overfit spurious Ayurvedic constitutional attributes (`metrics.json`). Note: RF training impurity distributes small random splits across one-hot categories (`0.0718` for 7-category `prakriti`), which permutation importance correctly exposes as non-predictive out-of-sample.

---

## 9. Model Calibration

Source: `ml-service/artifacts/metrics.json["calibration"]`, `metrics.json["test_metrics"]`, `docs/ml/results.md`, and `train.py` lines 489–524.

- **Method Tested**: Platt Scaling / Logistic Sigmoid calibration (`CalibratedClassifierCV(method="sigmoid", cv=5)`) evaluated strictly on 5-fold training out-of-fold probabilities (`N = 1,600`).
- **Selection Outcome**:
  - **Uncalibrated 5-Fold CV Brier Score**: `0.1603`
  - **Sigmoid-Calibrated 5-Fold CV Brier Score**: `0.1422` (reduction of `0.0181`, >11% relative Brier improvement) -> **`calibration_applied: true`**.
- **Held-Out Test Set Calibration (`N = 400`)**: **Brier Score = `0.1477`** (95% CI `[0.1256, 0.1687]`), outperforming uncalibrated `DecisionTreeClassifier` (`0.2015`) and `LogisticRegression` (`0.1782`).
- **5x5 Repeated CV Brier Stability (`N = 2,000`)**: `0.1442 ± 0.0068`.

---

## 10. Results Interpretation

1. **Monotonic Risk Stratification for Trial Coordinators**: Although class imbalance (~25% prevalence) and intentional irreducible noise (`5%` random flips + unobserved motivation variable) constrain binary point recall at high thresholds, calibrated probability ranking cleanly separates the test cohort: High-risk participants (`>= 0.60`) exhibit an **81.82% actual dropout rate** (`27/33`), over **5x higher** than Low-risk participants (**15.61%**, `47/301`).
2. **Threshold Trade-off Alignment with Clinical Operations**:
   - Operating at **`0.30` (Train-CV Optimal F1)** captures **53.00%** of dropouts (`53/100`) at **53.54%** precision—appropriate for low-cost retention nudges (Medium+High combined worklist).
   - Escalating at **`0.60` (High-Risk Band)** achieves **81.82% precision** (`27/33`)—minimizing coordinator alarm fatigue for resource-intensive home visits or travel stipends.
3. **Dominance of Behavioral Adherence Signals**: Consistent with `generator.yaml`, `visit_compliance_pct` (`+0.08752` permutation AUC drop) and `missed_visits` (`+0.03995`) are the strongest predictors at Visit 3, with `age`, `ae_max_severity`, `ae_count`, and `distance_km` providing secondary risk refinement. Because `missed_visits` and `visit_compliance_pct` are structurally anti-correlated (`r = -0.941`), importance is split across the pair.

---

## 11. Limitations

1. **100% Synthetic Data Only**: Trained and evaluated exclusively on `synthetic_dropout_v1.csv` (`N = 2,000`). High-band precision (`81.82%`) and ROC-AUC (`0.7641`) demonstrate statistical signal recovery of a mathematical equation—**not real-world clinical trial accuracy**.
2. **No Prospective Clinical Validation**: Zero real AIIA or AYUSH patient outcomes were available; no clinical efficacy, certification, or medical-device compliance is claimed.
3. **Single Fixed Prediction Milestone (Visit 3 of 8)**: Risk predictions cannot be run prior to Visit 3 completion (enforced via HTTP `409` in the backend), and dynamic attrition signals emerging during Visits 4–8 are outside model scope.
4. **Modest Dataset Size & Wide Confidence Intervals**: With `N = 400` test rows (`100` positives), finite-sample uncertainty remains visible (e.g., 95% CI width of `0.109` on ROC-AUC and wider bounds on `Other` gender `n = 8`).
5. **Correlated Adherence Features Split Importance**: `missed_visits` and `visit_compliance_pct` share strong inverse dependence (`r = -0.941`), which divides Gini impurity and SHAP contributions between them.
6. **Per-Participant vs. Global Explainability Calibration Note**: Within `explain.py`, `TreeExplainer` operates on the base `RandomForestClassifier` probability trees prior to Sigmoid calibration; therefore SHAP log-odds/probability additive magnitudes explain tree-score direction consistently while final calibrated probability comes from `CalibratedClassifierCV`.

---

## 12. Collected & Generated Figures Index (`docs/report_assets/ml_figures/`)

All **10 original 200 DPI figures** from `docs/ml/figures/` were copied cleanly without modifying originals, and **3 supplementary 300 DPI academic figures** (`cv_performance_summary.png`, `risk_band_distribution.png`, `threshold_metrics_comparison.png`) were generated directly from `ml-service/artifacts/metrics.json`.

| # | Figure Filename (`docs/report_assets/ml_figures/`) | Recommended Report Chapter | Suggested Academic Caption | Provenance |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `class_distribution.png` | Ch. 4 — Dataset & Methodology | **Figure 4.1**: Class balance of the frozen synthetic dropout cohort (`synthetic_dropout_v1.csv`, `N = 2,000`, `seed = 42`) showing `75.05%` retained vs. `24.95%` dropped out before Visit 8. | Copied from `docs/ml/figures/` |
| 2 | `cv_performance_summary.png` | Ch. 5 — Model Training & Selection | **Figure 5.1**: Five-fold stratified CV ROC-AUC model selection (`N = 1,600`) against the `+1 SD` adoption threshold (`0.8005`) and 5x5 repeated stratified CV stability across all `2,000` synthetic rows. | Generated at 300 DPI from `metrics.json` |
| 3 | `baseline_comparison.png` | Ch. 6 — Results & Evaluation | **Figure 6.1**: Held-out test set (`N = 400`) ROC-AUC and PR-AUC benchmark comparison across Dummy, Decision Tree, Logistic Regression, and calibrated Random Forest (`v1.0-rf`). | Copied from `docs/ml/figures/` |
| 4 | `roc_curve.png` | Ch. 6 — Results & Evaluation | **Figure 6.2**: Receiver Operating Characteristic (ROC) curves on the held-out synthetic test set (`N = 400`), highlighting `v1.0-rf` ROC-AUC = `0.7641` (`95% CI [0.7099, 0.8193]`). | Copied from `docs/ml/figures/` |
| 5 | `pr_curve.png` | Ch. 6 — Results & Evaluation | **Figure 6.3**: Precision-Recall curve on the held-out synthetic test set (`N = 400`) relative to the `0.2495` dropout prevalence baseline (`v1.0-rf` PR-AUC = `0.5938`). | Copied from `docs/ml/figures/` |
| 6 | `confusion_matrix.png` | Ch. 6 — Results & Evaluation | **Figure 6.4**: Held-out test set (`N = 400`) confusion matrices comparing default threshold `0.50` (`TP=32, FP=12, TN=288, FN=68`) and Train-CV F1-optimal cutoff `0.30` (`TP=53, FP=46, TN=254, FN=47`). | Copied from `docs/ml/figures/` |
| 7 | `threshold_metrics_comparison.png` | Ch. 6 — Results & Evaluation | **Figure 6.5**: Precision, Recall, and F1-score sensitivity across clinical operating thresholds (`0.30` outreach, `0.50` benchmark, `0.60` high-risk alert) on the `N = 400` test set. | Generated at 300 DPI from `metrics.json` |
| 8 | `calibration_curve.png` | Ch. 6 — Calibration & Risk Stratification | **Figure 6.6**: Reliability diagram comparing predicted dropout probability against observed fraction (`Brier = 0.1477`) after Sigmoid calibration on Visit-3 RF scores. | Copied from `docs/ml/figures/` |
| 9 | `risk_band_distribution.png` | Ch. 6 — Calibration & Risk Stratification | **Figure 6.7**: Cohort allocation (`Low: 301`, `Medium: 66`, `High: 33`) and stacked dropout outcomes on the `N = 400` synthetic test set. | Generated at 300 DPI from `metrics.json` |
| 10 | `risk_band_dropout_rate.png` | Ch. 6 — Calibration & Risk Stratification | **Figure 6.8**: Monotonic rise in observed synthetic dropout rate across predicted bands: `15.61%` (Low), `39.39%` (Medium), and `81.82%` (High). | Copied from `docs/ml/figures/` |
| 11 | `feature_importance_permutation.png` | Ch. 6 — Explainability & Bias Audit | **Figure 6.9**: Test-set permutation importance (`30` repeats, `95% CI`) demonstrating dominance of adherence features and near-zero importance for negative controls (`prakriti`, `dosha`). | Copied from `docs/ml/figures/` |
| 12 | `shap_summary.png` | Ch. 6 — Explainability & Bias Audit | **Figure 6.10**: Global SHAP beeswarm summary illustrating feature directionality (lower visit compliance and more missed visits push participants toward higher dropout risk). | Copied from `docs/ml/figures/` |
| 13 | `learning_curve.png` | Ch. 6 — Sample Efficiency Analysis | **Figure 6.11**: Validation ROC-AUC, PR-AUC, and Brier progression evaluated across `200`, `500`, `1,000`, and `2,000` synthetic training rows. | Copied from `docs/ml/figures/` |

---

## 13. Source Files Inspected & Non-Modification Audit

### Source Files Inspected
- `ml-service/artifacts/metrics.json`
- `ml-service/artifacts/feature_schema.json`
- `ml-service/artifacts/thresholds.yaml`
- `ml-service/artifacts/model.sha256`
- `ml-service/config/generator.yaml`
- `ml-service/data/data_dictionary.md`
- `ml-service/src/train.py`
- `docs/ml/model_card.md`
- `docs/ml/results.md`
- `docs/ml/generator_report.md`
- `docs/ml/figures/*.png`

### Unavailable Metrics / Unstored Granular Outputs
- **Raw per-fold CV score arrays** (`5-fold` and `5x5` individual fold metrics): aggregated into `mean` and `std` inside `metrics.json`; individual fold arrays were not serialized to disk during training.
- **Per-row test-set prediction CSV** (`y_test`, `test_probs` per `SYN-xxxx` test ID): summarized into confusion matrices, calibration curve bins, ROC/PR figures, and `metrics.json` inside `train.py`; per-subject test probabilities are not stored separately on disk.
- **Real-world AIIA clinical metrics**: Unavailable because zero real patient records exist in this academic prototype.

### Integrity Confirmation
- **No model retraining occurred.**
- **No existing dataset (`synthetic_dropout_v1.csv`, `demo_cohort_v1.csv`), threshold YAML, `model.pkl`, `model.sha256`, `metrics.json`, or `docs/ml/` document was modified.**
- **No Git commits or pushes were executed.**
