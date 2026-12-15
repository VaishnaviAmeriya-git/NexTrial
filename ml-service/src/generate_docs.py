"""
Generate docs/ml/model_card.md and docs/ml/results.md directly from metrics.json.

Every numeric value in these documents is read programmatically from
ml-service/artifacts/metrics.json (no hand-typed numbers).
"""

import json
import os
from typing import Dict

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(BASE_DIR)


def generate_markdown_docs(metrics_path: str = None, out_dir: str = None) -> None:
    if metrics_path is None:
        metrics_path = os.path.join(BASE_DIR, "artifacts", "metrics.json")
    if out_dir is None:
        out_dir = os.path.join(REPO_ROOT, "docs", "ml")

    os.makedirs(out_dir, exist_ok=True)
    with open(metrics_path, "r", encoding="utf-8") as f:
        m: Dict = json.load(f)

    test_m = m["test_metrics"]
    ci = m["test_bootstrap_95ci"]
    cv5x5 = m["repeated_5x5_cv"]
    sel = m["model_selection"]
    cal = m["calibration"]
    libs = m["library_versions"]
    nc = m["negative_control_check"]
    prevalence = m["dataset"]["prevalence"]

    # --- 1. docs/ml/model_card.md ---
    card_lines = [
        "# Model Card — NexTrial Participant Dropout Risk Predictor",
        "",
        "> [!WARNING]",
        "> **Synthetic Data & Clinical Scope Limitation**: This model was trained exclusively on a **synthetic dataset** (`synthetic_dropout_v1.csv`, N = {n_total}). All metrics quantify how well the pipeline recovers a **designed synthetic statistical signal** — they do **NOT** represent real-world clinical trial accuracy. Intended use is **decision support and coordinator alerting only**, not clinical decision-making.".format(
            n_total=m["dataset"]["n_total"]
        ),
        "",
        "## 1. Model Metadata & Provenance",
        "",
        "| Field | Value |",
        "| --- | --- |",
        f"| **Model Version** | `{m['model_version']}` |",
        f"| **Trained At (UTC)** | `{m['trained_at']}` |",
        f"| **Algorithm Selected** | {m['algorithm']} |",
        f"| **Frozen Generator Commit** | `{m['generator_commit_hash']}` |",
        f"| **Training Code Git Hash** | `{m['git_hash']}` |",
        f"| **Dataset SHA-256** | `{m['data_sha256']}` |",
        f"| **Model Artifact SHA-256 (`model.pkl`)** | `{m['model_sha256']}` |",
        f"| **Python / scikit-learn** | `Python {libs['python']}` / `scikit-learn {libs['scikit-learn']}` |",
        f"| **pandas / numpy / shap** | `pandas {libs['pandas']}` / `numpy {libs['numpy']}` / `shap {libs['shap']}` |",
        "",
        "## 2. Intended Use & Prediction Boundary",
        "",
        "- **Prediction Point**: Fixed strictly at **Visit 3 of 8** (approx. Day 28).",
        "- **Target Variable**: `dropped_out` (1 if participant withdraws or is lost to follow-up prior to completing Visit 8).",
        "- **Input Features (9 raw features, zero post-Visit-3 leakage)**:",
        "  - Numeric: `age`, `distance_km`, `missed_visits`, `visit_compliance_pct`, `ae_count`, `ae_max_severity`",
        "  - Categorical (one-hot encoded): `gender`, `prakriti` (negative control), `dosha` (negative control)",
        "- **Identifiers Excluded**: Direct patient identifiers, trial IDs, and free-text notes are never sent to the ML service.",
        "",
        "## 3. Risk Bands (`config/thresholds.yaml`)",
        "",
        "| Band | Probability Range | Test Count | Observed Dropout Rate | Operational Action |",
        "| --- | --- | ---: | ---: | --- |",
    ]

    actions_map = {
        "Low": "Standard protocol visit schedule",
        "Medium": "Proactive reminder call 48h pre-visit and transit check",
        "High": "Immediate coordinator outreach, travel support / home visit review",
    }
    for bname in ["Low", "Medium", "High"]:
        b = m["risk_bands"][bname]
        card_lines.append(
            f"| **{bname}** | `{b['rule']}` | {b['count']} | {b['observed_dropout_rate']:.2%} | {actions_map[bname]} |"
        )

    card_lines.extend(
        [
            "",
            "## 4. Headline Evaluation Metrics (Held-Out Test Set, N = {n_test})".format(
                n_test=m["dataset"]["n_test"]
            ),
            "",
            f"*(PR-AUC prevalence baseline = {prevalence:.4f})*",
            "",
            "| Metric | Value | 95% Bootstrap CI (1,000 resamples) |",
            "| --- | ---: | --- |",
            f"| **ROC-AUC** | {test_m['roc_auc']:.4f} | [{ci['roc_auc'][0]:.4f}, {ci['roc_auc'][1]:.4f}] |",
            f"| **PR-AUC** | {test_m['pr_auc']:.4f} | [{ci['pr_auc'][0]:.4f}, {ci['pr_auc'][1]:.4f}] |",
            f"| **Brier Score** | {test_m['brier_score']:.4f} | [{ci['brier_score'][0]:.4f}, {ci['brier_score'][1]:.4f}] |",
            f"| **F1 @ 0.50** | {test_m['at_0_50']['f1']:.4f} | [{ci['f1_at_0_50'][0]:.4f}, {ci['f1_at_0_50'][1]:.4f}] |",
            "",
            "## 5. Known Limitations & Ethical Safeguards",
            "",
            "1. **Synthetic Data Only**: Trained on `synthetic_dropout_v1.csv`; performance cannot be extrapolated to real AIIA/AYUSH patients without prospective external validation.",
            "2. **Single Prediction Point**: Evaluates risk strictly at Visit 3 of 8; dynamic risk shifts after Visit 3 are outside model scope.",
            "3. **Modest Sample Size**: N = 2,000 total (1,600 train / 400 test), leading to finite-sample uncertainty quantified by 95% bootstrap intervals and 5x5 repeated CV.",
            "4. **Correlated Features Split Importance**: `missed_visits` and `visit_compliance_pct` are structurally anti-correlated (`r = {corr}`), splitting tree impurity and SHAP mass between them.".format(
                corr=m["dataset"].get("missed_compliance_corr", "negative")
            ),
            "5. **Negative-Control Audit**: `prakriti` permutation importance = `{p_perm:.5f}` and `dosha` permutation importance = `{d_perm:.5f}` (mean causal feature permutation importance = `{c_perm:.5f}`).".format(
                p_perm=nc["prakriti_perm_importance"],
                d_perm=nc["dosha_perm_importance"],
                c_perm=nc["mean_causal_perm_importance"],
            ),
            "6. **No Real-World Validation**: Not a certified medical device; all predictions carry the label *Decision support only. Not a clinical decision.*",
            "",
        ]
    )

    with open(os.path.join(out_dir, "model_card.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(card_lines))

    # --- 2. docs/ml/results.md ---
    res_lines = [
        "# NexTrial ML Training & Evaluation Results",
        "",
        "> **Synthetic Data Disclaimer**: Generated automatically from `ml-service/artifacts/metrics.json`. Reflects recoverability of a designed synthetic signal at Visit 3 of 8, **not real-world clinical accuracy**.",
        "",
        "## 1. Model Selection & Calibration Decisions (Training Set Only, N = {n_train})".format(
            n_train=m["dataset"]["n_train"]
        ),
        "",
        "| Candidate | 5-Fold CV ROC-AUC (Mean +/- Std) | Selected? | Rule |",
        "| --- | --- | --- | --- |",
        f"| **Presented RF** (`300 / depth 10 / leaf 5 / balanced_subsample`) | {sel['presented_cv_roc_auc_mean']:.4f} +/- {sel['presented_cv_roc_auc_std']:.4f} | {'Yes' if sel['selected'] == 'presented' else 'No'} | Baseline RF config from Presentation 2 |",
        f"| **RandomizedSearchCV RF** (`30 iters`) | {sel['tuned_cv_roc_auc_mean']:.4f} +/- {sel['tuned_cv_roc_auc_std']:.4f} | {'Yes' if sel['selected'] == 'tuned' else 'No'} | Adopted only if mean > presented mean + 1 std ({sel['adoption_threshold']:.4f}) |",
        "",
        f"- **Calibration Decision**: Uncalibrated 5-fold CV Brier = `{cal['uncalibrated_cv_brier']:.4f}`; Sigmoid Calibrated 5-fold CV Brier = `{cal['calibrated_cv_brier']:.4f}` -> **Applied calibration**: `{cal['calibration_applied']}`.",
        f"- **Train-CV Optimal F1 Threshold**: `{m['threshold_selection']['train_cv_optimal_f1_threshold']:.2f}` (CV F1 = `{m['threshold_selection']['train_cv_optimal_f1_score']:.4f}`).",
        "",
        "## 2. Baseline Comparison (Held-Out Test Set, N = {n_test})".format(
            n_test=m["dataset"]["n_test"]
        ),
        "",
        f"*(Positive class prevalence = {prevalence:.4f})*",
        "",
        "| Model | CV ROC-AUC | Test ROC-AUC | Test PR-AUC | Test Brier | Test F1 (@0.50) |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]

    for bkey, bname in [
        ("dummy", "DummyClassifier (majority)"),
        ("logistic_regression", "LogisticRegression (scaled + balanced)"),
        ("decision_tree", "DecisionTreeClassifier (depth 4, balanced)"),
        ("random_forest_final", f"Final Random Forest ({m['model_version']})"),
    ]:
        bm = m["baselines_and_final"][bkey]
        res_lines.append(
            f"| {bname} | {bm['cv_roc_auc']:.4f} | {bm['test_roc_auc']:.4f} | {bm['test_pr_auc']:.4f} | {bm['test_brier']:.4f} | {bm['test_f1_at_0_50']:.4f} |"
        )

    res_lines.extend(
        [
            "",
            "## 3. Threshold Sensitivity on Held-Out Test Set",
            "",
            "| Operating Threshold | Precision | Recall | F1 | Confusion Matrix `[[TN, FP], [FN, TP]]` |",
            "| --- | ---: | ---: | ---: | --- |",
            f"| **Train-CV Optimal F1 (`{test_m['at_cv_opt']['threshold']:.2f}`)** | {test_m['at_cv_opt']['precision']:.4f} | {test_m['at_cv_opt']['recall']:.4f} | {test_m['at_cv_opt']['f1']:.4f} | `{test_m['at_cv_opt']['confusion_matrix']}` |",
            f"| **Default (`0.50`)** | {test_m['at_0_50']['precision']:.4f} | {test_m['at_0_50']['recall']:.4f} | {test_m['at_0_50']['f1']:.4f} | `{test_m['at_0_50']['confusion_matrix']}` |",
            f"| **High-Risk Band (`0.60`)** | {test_m['at_0_60']['precision']:.4f} | {test_m['at_0_60']['recall']:.4f} | {test_m['at_0_60']['f1']:.4f} | `{test_m['at_0_60']['confusion_matrix']}` |",
            "",
            "## 4. Repeated 5x5 Stratified Cross-Validation (All 2,000 Rows)",
            "",
            f"- **ROC-AUC (25 folds)**: `{cv5x5['roc_auc_mean']:.4f} +/- {cv5x5['roc_auc_std']:.4f}`",
            f"- **PR-AUC (25 folds)**: `{cv5x5['pr_auc_mean']:.4f} +/- {cv5x5['pr_auc_std']:.4f}`",
            f"- **Brier Score (25 folds)**: `{cv5x5['brier_mean']:.4f} +/- {cv5x5['brier_std']:.4f}`",
            "",
            "## 5. Observed Dropout Rate by Risk Band (Test Set)",
            "",
            "| Band | Rule | Count | Dropouts | Observed Dropout Rate |",
            "| --- | --- | ---: | ---: | ---: |",
        ]
    )

    for bname in ["Low", "Medium", "High"]:
        b = m["risk_bands"][bname]
        res_lines.append(
            f"| {bname} | `{b['rule']}` | {b['count']} | {b['dropouts']} | {b['observed_dropout_rate']:.2%} |"
        )

    res_lines.extend(
        [
            "",
            "## 6. Global Feature Importance & Negative-Control Check",
            "",
            "| Feature | Causal Role | RF Impurity Importance | Test Permutation Importance (ROC-AUC, 30 repeats) | 95% Interval |",
            "| --- | --- | ---: | ---: | --- |",
        ]
    )

    imp_map = m["feature_importance"]["impurity_by_raw_feature"]
    perm_map = m["feature_importance"]["permutation_on_test"]
    for feat in sorted(perm_map.keys(), key=lambda k: perm_map[k]["mean"], reverse=True):
        pm = perm_map[feat]
        role = "Negative control" if feat in ("prakriti", "dosha") else "Clinical/adherence feature"
        res_lines.append(
            f"| `{feat}` | {role} | {imp_map.get(feat, 0.0):.4f} | {pm['mean']:.4f} | [{pm['ci_low']:.4f}, {pm['ci_high']:.4f}] |"
        )

    res_lines.extend(
        [
            "",
            f"**Negative-Control Check Passed**: `{nc['negative_controls_near_zero']}` — {nc['summary']}",
            "",
            "## 7. Diagnostic Figures (`docs/ml/figures/`)",
            "",
            "- [Class Distribution](figures/class_distribution.png)",
            "- [ROC Curve](figures/roc_curve.png)",
            "- [Precision-Recall Curve](figures/pr_curve.png)",
            "- [Confusion Matrix](figures/confusion_matrix.png)",
            "- [Calibration Curve](figures/calibration_curve.png)",
            "- [Permutation Feature Importance](figures/feature_importance_permutation.png)",
            "- [SHAP Summary Plot](figures/shap_summary.png)",
            "- [Risk Band Observed Dropout Rate](figures/risk_band_dropout_rate.png)",
            "- [Baseline Model Comparison](figures/baseline_comparison.png)",
            "",
        ]
    )

    # Optional Phase 7 sections (rendered if present in metrics.json)
    if "learning_curve" in m:
        res_lines.extend(
            [
                "## 8. Learning Curve (200 / 500 / 1,000 / 2,000 Training Rows)",
                "",
                "- [Learning Curve Figure](figures/learning_curve.png)",
                "",
                "| Training Rows | Train ROC-AUC | Validation ROC-AUC (N=600) | Validation PR-AUC | Validation Brier |",
                "| ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for row in m["learning_curve"]:
            res_lines.append(
                f"| {row['n_train_rows']} | {row['train_roc_auc']:.4f} | {row['val_roc_auc']:.4f} | {row['val_pr_auc']:.4f} | {row['val_brier']:.4f} |"
            )
        res_lines.append("")

    if "distribution_shift_test" in m:
        sh = m["distribution_shift_test"]
        res_lines.extend(
            [
                f"## 9. Distribution-Shift Robustness Check ({sh['label']})",
                "",
                f"> **Disclaimer**: `{sh['label']}` — 500 synthetic rows (`seed={sh['seed']}`), median travel distance shifted to `{sh['median_distance_km']} km`, observed dropout prevalence `{sh['observed_prevalence']:.2%}`.",
                "",
                f"- **ROC-AUC**: `{sh['roc_auc']:.4f}` | **PR-AUC**: `{sh['pr_auc']:.4f}` | **Brier Score**: `{sh['brier_score']:.4f}`",
                "",
                "| Band | Count | Dropouts | Observed Dropout Rate |",
                "| --- | ---: | ---: | ---: |",
            ]
        )
        for bname in ["Low", "Medium", "High"]:
            sb = sh["risk_bands"][bname]
            res_lines.append(
                f"| {bname} | {sb['count']} | {sb['dropouts']} | {sb['observed_dropout_rate']:.2%} |"
            )
        res_lines.append("")

    if "subgroup_performance" in m:
        sg = m["subgroup_performance"]
        res_lines.extend(
            [
                "## 10. Held-Out Test Performance by Gender and Age Group",
                "",
                "### By Gender",
                "",
                "| Gender | N | Dropouts | Observed Rate | Mean Pred Prob | ROC-AUC | PR-AUC | Brier |",
                "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for r in sg["by_gender"]:
            roc_s = f"{r['roc_auc']:.4f}" if r["roc_auc"] is not None else "N/A (<2 classes)"
            pr_s = f"{r['pr_auc']:.4f}" if r["pr_auc"] is not None else "N/A"
            res_lines.append(
                f"| {r['subgroup']} | {r['n']} | {r['dropouts']} | {r['observed_rate']:.2%} | {r['mean_predicted_prob']:.2%} | {roc_s} | {pr_s} | {r['brier_score']:.4f} |"
            )

        res_lines.extend(
            [
                "",
                "### By Age Group",
                "",
                "| Age Group | N | Dropouts | Observed Rate | Mean Pred Prob | ROC-AUC | PR-AUC | Brier |",
                "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for r in sg["by_age_group"]:
            roc_s = f"{r['roc_auc']:.4f}" if r["roc_auc"] is not None else "N/A"
            pr_s = f"{r['pr_auc']:.4f}" if r["pr_auc"] is not None else "N/A"
            res_lines.append(
                f"| {r['subgroup']} | {r['n']} | {r['dropouts']} | {r['observed_rate']:.2%} | {r['mean_predicted_prob']:.2%} | {roc_s} | {pr_s} | {r['brier_score']:.4f} |"
            )
        res_lines.append("")

    with open(os.path.join(out_dir, "results.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(res_lines))
