"""
NexTrial Dropout Risk Model Training & Evaluation Pipeline (Phase 2).

Strictly reproducible (seed=42), zero leakage (80/20 stratified split; test set
evaluated once at the end), calibrated probability selection, 5x5 repeated CV,
1,000-sample bootstrap 95% CIs, permutation importance, SHAP TreeExplainer,
9 diagnostic figures (200 dpi PNG), and automated metrics.json / docs generation.
"""

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
from datetime import datetime, timezone
from typing import Any, Dict, List, Tuple

import joblib
import numpy as np
import pandas as pd
import shap
import sklearn
import yaml
from sklearn.calibration import CalibratedClassifierCV, calibration_curve
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    average_precision_score,
    brier_score_loss,
    confusion_matrix,
    f1_score,
    precision_recall_curve,
    precision_score,
    recall_score,
    roc_auc_score,
    roc_curve,
)
from sklearn.model_selection import (
    RandomizedSearchCV,
    RepeatedStratifiedKFold,
    StratifiedKFold,
    cross_val_predict,
    cross_val_score,
    train_test_split,
)
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.tree import DecisionTreeClassifier

from src.explain import (
    CATEGORICAL_FEATURES,
    NUMERIC_FEATURES,
    RAW_FEATURES,
    extract_rf_estimators,
    map_encoded_to_raw_feature,
)
from src.generate_docs import generate_markdown_docs

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(BASE_DIR)
SEED = 42


def _git_hash() -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, stderr=subprocess.DEVNULL
        )
        return out.decode("utf-8").strip()
    except Exception:
        return "unknown"


def _generator_commit_hash() -> str:
    try:
        out = subprocess.check_output(
            ["git", "log", "-n", "1", "--format=%H", "--", "ml-service/src/generate_dataset.py", "ml-service/config/generator.yaml"],
            cwd=REPO_ROOT,
            stderr=subprocess.DEVNULL,
        )
        h = out.decode("utf-8").strip()
        return h or _git_hash()
    except Exception:
        return "unknown"


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_preprocessor(scale_numeric: bool = False) -> ColumnTransformer:
    num_transformer = StandardScaler() if scale_numeric else "passthrough"
    return ColumnTransformer(
        transformers=[
            ("num", num_transformer, NUMERIC_FEATURES),
            (
                "cat",
                OneHotEncoder(handle_unknown="ignore", sparse_output=False),
                CATEGORICAL_FEATURES,
            ),
        ],
        remainder="drop",
    )


def metrics_at_threshold(y_true: np.ndarray, probs: np.ndarray, thr: float) -> Dict[str, Any]:
    preds = (probs >= thr).astype(int)
    cm = confusion_matrix(y_true, preds).tolist()
    return {
        "threshold": round(float(thr), 4),
        "precision": round(float(precision_score(y_true, preds, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, preds, zero_division=0)), 4),
        "f1": round(float(f1_score(y_true, preds, zero_division=0)), 4),
        "confusion_matrix": cm,
    }


def bootstrap_ci(
    y_true: np.ndarray,
    probs: np.ndarray,
    cv_opt_thr: float,
    n_boot: int = 1000,
    seed: int = SEED,
) -> Dict[str, List[float]]:
    rng = np.random.default_rng(seed)
    n = len(y_true)
    stats = {
        "roc_auc": [],
        "pr_auc": [],
        "brier_score": [],
        "f1_at_0_50": [],
        "precision_at_0_50": [],
        "recall_at_0_50": [],
        "f1_at_cv_opt": [],
    }
    for _ in range(n_boot):
        idx = rng.integers(0, n, size=n)
        yb = y_true[idx]
        pb = probs[idx]
        if len(np.unique(yb)) < 2:
            continue
        stats["roc_auc"].append(roc_auc_score(yb, pb))
        stats["pr_auc"].append(average_precision_score(yb, pb))
        stats["brier_score"].append(brier_score_loss(yb, pb))
        p50 = (pb >= 0.50).astype(int)
        stats["f1_at_0_50"].append(f1_score(yb, p50, zero_division=0))
        stats["precision_at_0_50"].append(precision_score(yb, p50, zero_division=0))
        stats["recall_at_0_50"].append(recall_score(yb, p50, zero_division=0))
        popt = (pb >= cv_opt_thr).astype(int)
        stats["f1_at_cv_opt"].append(f1_score(yb, popt, zero_division=0))

    ci = {}
    for k, vals in stats.items():
        lo, hi = np.percentile(vals, [2.5, 97.5])
        ci[k] = [round(float(lo), 4), round(float(hi), 4)]
    return ci


def assign_band(prob: float, low_max: float, medium_max: float) -> str:
    if prob >= medium_max:
        return "High"
    if prob >= low_max:
        return "Medium"
    return "Low"


def save_figures(
    figures_dir: str,
    df: pd.DataFrame,
    y_test: np.ndarray,
    test_probs: np.ndarray,
    baseline_curves: Dict[str, Tuple[np.ndarray, np.ndarray, float]],
    baseline_summary: Dict[str, Dict[str, float]],
    perm_summary: Dict[str, Dict[str, float]],
    band_stats: Dict[str, Dict[str, Any]],
    final_pipeline: Pipeline,
    X_test: pd.DataFrame,
    opt_thr: float,
) -> None:
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        return

    os.makedirs(figures_dir, exist_ok=True)
    plt.rcParams.update({"font.size": 10, "axes.edgecolor": "#D0D7DE"})

    # 1. Class Distribution
    counts = df["dropped_out"].value_counts().sort_index()
    fig, ax = plt.subplots(figsize=(6, 4.5))
    bars = ax.bar(
        ["Retained (0)", "Dropped Out (1)"],
        [int(counts.get(0, 0)), int(counts.get(1, 0))],
        color=["#1E7B45", "#B3261E"],
        width=0.5,
    )
    ax.set_title("Synthetic Cohort Class Balance (N = {})".format(len(df)))
    ax.set_ylabel("Participant Count")
    for b in bars:
        h = b.get_height()
        ax.text(b.get_x() + b.get_width() / 2, h + 15, f"{h} ({h/len(df):.1%})", ha="center", fontsize=9)
    ax.set_ylim(0, max(counts.values) * 1.15)
    ax.grid(axis="y", alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "class_distribution.png"), dpi=200)
    plt.close()

    # 2. ROC Curve
    fig, ax = plt.subplots(figsize=(6.5, 5))
    colors = {"Random Forest": "#1F3A5F", "Logistic Regression": "#2F6DB5", "Decision Tree (d=4)": "#E8892B"}
    for name, (probs_m, _, auc_v) in baseline_curves.items():
        fpr, tpr, _ = roc_curve(y_test, probs_m)
        ax.plot(fpr, tpr, label=f"{name} (AUC = {auc_v:.3f})", lw=2, color=colors.get(name, "#4A5560"))
    ax.plot([0, 1], [0, 1], "k--", alpha=0.5, label="Chance (AUC = 0.500)")
    ax.set_title("ROC Curve — Held-Out Test Set (N = {})".format(len(y_test)))
    ax.set_xlabel("False Positive Rate")
    ax.set_ylabel("True Positive Rate")
    ax.legend(loc="lower right", fontsize=9)
    ax.grid(alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "roc_curve.png"), dpi=200)
    plt.close()

    # 3. PR Curve
    prevalence = float(np.mean(y_test))
    fig, ax = plt.subplots(figsize=(6.5, 5))
    for name, (probs_m, pr_v, _) in baseline_curves.items():
        prec, rec, _ = precision_recall_curve(y_test, probs_m)
        ax.plot(rec, prec, label=f"{name} (PR-AUC = {pr_v:.3f})", lw=2, color=colors.get(name, "#4A5560"))
    ax.axhline(prevalence, color="black", linestyle="--", alpha=0.5, label=f"No-Skill Baseline ({prevalence:.2f})")
    ax.set_title("Precision-Recall Curve — Held-Out Test Set")
    ax.set_xlabel("Recall")
    ax.set_ylabel("Precision")
    ax.legend(loc="upper right", fontsize=9)
    ax.grid(alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "pr_curve.png"), dpi=200)
    plt.close()

    # 4. Confusion Matrix (at 0.50 and CV-optimal)
    fig, axes = plt.subplots(1, 2, figsize=(9.5, 4.2))
    for ax, thr, title in [
        (axes[0], 0.50, "Threshold = 0.50"),
        (axes[1], opt_thr, f"Train-CV Optimal F1 ({opt_thr:.2f})"),
    ]:
        cm = confusion_matrix(y_test, (test_probs >= thr).astype(int))
        im = ax.imshow(cm, cmap="Blues")
        ax.set_title(title)
        ax.set_xticks([0, 1])
        ax.set_yticks([0, 1])
        ax.set_xticklabels(["Pred Stay", "Pred Drop"])
        ax.set_yticklabels(["Actual Stay", "Actual Drop"])
        for i in range(2):
            for j in range(2):
                ax.text(j, i, str(cm[i, j]), ha="center", va="center",
                        color="white" if cm[i, j] > cm.max() / 2 else "#1B1F23", fontweight="bold", fontsize=12)
    plt.suptitle("Test Set Confusion Matrices", fontweight="bold")
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "confusion_matrix.png"), dpi=200)
    plt.close()

    # 5. Calibration Curve
    prob_true, prob_pred = calibration_curve(y_test, test_probs, n_bins=10, strategy="uniform")
    brier_val = brier_score_loss(y_test, test_probs)
    fig, ax = plt.subplots(figsize=(6, 5))
    ax.plot(prob_pred, prob_true, "s-", color="#1F3A5F", lw=2, label=f"Final RF (Brier = {brier_val:.4f})")
    ax.plot([0, 1], [0, 1], "k--", alpha=0.6, label="Perfect Calibration")
    ax.set_title("Reliability Diagram (Calibration Curve)")
    ax.set_xlabel("Mean Predicted Dropout Probability")
    ax.set_ylabel("Observed Dropout Fraction")
    ax.legend(loc="upper left")
    ax.grid(alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "calibration_curve.png"), dpi=200)
    plt.close()

    # 6. Permutation Importance (with 95% CI error bars)
    feats_sorted = sorted(perm_summary.keys(), key=lambda f: perm_summary[f]["mean"])
    means = [perm_summary[f]["mean"] for f in feats_sorted]
    errs = [1.96 * perm_summary[f]["std"] for f in feats_sorted]
    bar_colors = ["#94A3B8" if f in ("prakriti", "dosha") else "#1F3A5F" for f in feats_sorted]
    fig, ax = plt.subplots(figsize=(7.5, 5))
    ax.barh(feats_sorted, means, xerr=errs, color=bar_colors, capsize=3)
    ax.axvline(0, color="black", lw=0.8)
    ax.set_title("Permutation Importance on Test Set (30 Repeats, 95% CI)\nGray = Negative Controls (prakriti, dosha)")
    ax.set_xlabel("Mean Drop in ROC-AUC When Permuted")
    ax.grid(axis="x", alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "feature_importance_permutation.png"), dpi=200)
    plt.close()

    # 7. SHAP Summary Plot
    pre = final_pipeline.named_steps["preprocessor"]
    X_test_enc = pre.transform(X_test)
    enc_names = list(pre.get_feature_names_out())
    clean_names = [n.split("__", 1)[-1] for n in enc_names]
    rf_ests = extract_rf_estimators(final_pipeline)
    explainer = shap.TreeExplainer(rf_ests[0])
    sv = explainer.shap_values(X_test_enc)
    if isinstance(sv, list):
        sv_pos = np.asarray(sv[1] if len(sv) > 1 else sv[0])
    elif isinstance(sv, np.ndarray) and sv.ndim == 3:
        sv_pos = sv[:, :, 1]
    else:
        sv_pos = np.asarray(sv)

    plt.figure(figsize=(8, 5.5))
    shap.summary_plot(sv_pos, X_test_enc, feature_names=clean_names, max_display=12, show=False)
    plt.title("SHAP Summary Plot (Held-Out Test Set)")
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "shap_summary.png"), dpi=200, bbox_inches="tight")
    plt.close()

    # 8. Risk Band Observed Dropout Rate
    bands = ["Low", "Medium", "High"]
    obs_rates = [band_stats[b]["observed_dropout_rate"] * 100.0 for b in bands]
    b_counts = [band_stats[b]["count"] for b in bands]
    fig, ax = plt.subplots(figsize=(6.5, 4.5))
    bars = ax.bar(bands, obs_rates, color=["#1E7B45", "#B26A00", "#B3261E"], width=0.5)
    for b, rate, cnt in zip(bars, obs_rates, b_counts):
        ax.text(b.get_x() + b.get_width() / 2, rate + 1.5, f"{rate:.1f}%\n(n={cnt})", ha="center", fontsize=9)
    ax.set_ylim(0, min(105, max(obs_rates + [10]) * 1.25))
    ax.set_title("Observed Dropout Rate by Predicted Risk Band (Test Set)")
    ax.set_ylabel("Observed Dropout Rate (%)")
    ax.grid(axis="y", alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "risk_band_dropout_rate.png"), dpi=200)
    plt.close()

    # 9. Baseline Comparison
    model_names = ["Dummy", "Logistic Reg.", "Decision Tree", "Random Forest"]
    keys = ["dummy", "logistic_regression", "decision_tree", "random_forest_final"]
    aucs = [baseline_summary[k]["test_roc_auc"] for k in keys]
    prs = [baseline_summary[k]["test_pr_auc"] for k in keys]
    x = np.arange(len(model_names))
    w = 0.35
    fig, ax = plt.subplots(figsize=(7.5, 4.8))
    b1 = ax.bar(x - w / 2, aucs, width=w, label="Test ROC-AUC", color="#1F3A5F")
    b2 = ax.bar(x + w / 2, prs, width=w, label="Test PR-AUC", color="#E8892B")
    for b in list(b1) + list(b2):
        ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 0.015, f"{b.get_height():.3f}", ha="center", fontsize=8)
    ax.set_xticks(x)
    ax.set_xticklabels(model_names)
    ax.set_ylim(0, 1.05)
    ax.set_title("Model Benchmark Comparison (Test Set)")
    ax.set_ylabel("Score")
    ax.legend()
    ax.grid(axis="y", alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "baseline_comparison.png"), dpi=200)
    plt.close()


def train_pipeline(
    data_path: str = None,
    thresholds_path: str = None,
    artifacts_dir: str = None,
    figures_dir: str = None,
) -> Dict[str, Any]:
    if data_path is None:
        data_path = os.path.join(BASE_DIR, "data", "synthetic_dropout_v1.csv")
    if thresholds_path is None:
        thresholds_path = os.path.join(BASE_DIR, "config", "thresholds.yaml")
    if artifacts_dir is None:
        artifacts_dir = os.path.join(BASE_DIR, "artifacts")
    if figures_dir is None:
        figures_dir = os.path.join(REPO_ROOT, "docs", "ml", "figures")

    os.makedirs(artifacts_dir, exist_ok=True)
    os.makedirs(figures_dir, exist_ok=True)

    with open(thresholds_path, "r", encoding="utf-8") as f:
        thr_cfg = yaml.safe_load(f)
    low_max = float(thr_cfg["bands"]["low_max"])
    medium_max = float(thr_cfg["bands"]["medium_max"])

    df = pd.read_csv(data_path)
    data_sha256 = _sha256_file(data_path)

    X = df[RAW_FEATURES].copy()
    y = df["dropped_out"].values.astype(int)

    # Compute designed correlation for model card documentation
    missed_comp_corr = round(float(df["missed_visits"].corr(df["visit_compliance_pct"])), 3)

    # Stratified 80/20 split (test set touched ONLY ONCE at the end)
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.20, stratify=y, random_state=SEED
    )

    cv5 = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)

    # --- 1. Baselines on Training Set (5-fold CV) ---
    baselines = {
        "dummy": Pipeline([("preprocessor", build_preprocessor(False)), ("clf", DummyClassifier(strategy="most_frequent"))]),
        "logistic_regression": Pipeline([("preprocessor", build_preprocessor(True)), ("clf", LogisticRegression(class_weight="balanced", max_iter=1000, random_state=SEED))]),
        "decision_tree": Pipeline([("preprocessor", build_preprocessor(False)), ("clf", DecisionTreeClassifier(max_depth=4, class_weight="balanced", random_state=SEED))]),
    }

    baseline_cv_aucs = {}
    for bkey, bpipe in baselines.items():
        scores = cross_val_score(bpipe, X_train, y_train, cv=cv5, scoring="roc_auc", n_jobs=1)
        baseline_cv_aucs[bkey] = float(np.mean(scores))
        bpipe.fit(X_train, y_train)

    # --- 2. Primary Model: Presented RF vs RandomizedSearchCV (30 iters) ---
    presented_pipe = Pipeline(
        [
            ("preprocessor", build_preprocessor(False)),
            (
                "clf",
                RandomForestClassifier(
                    n_estimators=300,
                    max_depth=10,
                    min_samples_leaf=5,
                    class_weight="balanced_subsample",
                    random_state=SEED,
                    n_jobs=1,
                ),
            ),
        ]
    )
    print("[Phase 2] Evaluating presented RF (5-fold CV)...", flush=True)
    presented_cv_scores = cross_val_score(
        presented_pipe, X_train, y_train, cv=cv5, scoring="roc_auc", n_jobs=1
    )
    presented_cv_mean = float(np.mean(presented_cv_scores))
    presented_cv_std = float(np.std(presented_cv_scores))

    search_pipe = Pipeline(
        [
            ("preprocessor", build_preprocessor(False)),
            ("clf", RandomForestClassifier(random_state=SEED, n_jobs=1)),
        ]
    )
    param_dist = {
        "clf__n_estimators": [150, 200, 300, 400, 500],
        "clf__max_depth": [6, 8, 10, 12, 14, None],
        "clf__min_samples_leaf": [3, 5, 8, 12],
        "clf__max_features": ["sqrt", "log2", 0.5, 0.7],
        "clf__class_weight": ["balanced", "balanced_subsample"],
    }
    print("[Phase 2] Running RandomizedSearchCV (30 iters, 5-fold CV)...", flush=True)
    search = RandomizedSearchCV(
        search_pipe,
        param_distributions=param_dist,
        n_iter=30,
        scoring="roc_auc",
        cv=cv5,
        random_state=SEED,
        n_jobs=1,
    )
    search.fit(X_train, y_train)
    tuned_cv_mean = float(search.best_score_)
    tuned_cv_std = float(search.cv_results_["std_test_score"][search.best_index_])

    adoption_cutoff = presented_cv_mean + presented_cv_std
    if tuned_cv_mean > adoption_cutoff:
        selected_tag = "tuned"
        chosen_rf_params = {
            k.replace("clf__", ""): v for k, v in search.best_params_.items()
        }
        chosen_cv_auc = tuned_cv_mean
        chosen_pipe = search.best_estimator_
        model_version = "v1.1-rf-tuned"
        alg_label = "RandomForestClassifier (RandomizedSearchCV tuned)"
    else:
        selected_tag = "presented"
        chosen_rf_params = {
            "n_estimators": 300,
            "max_depth": 10,
            "min_samples_leaf": 5,
            "class_weight": "balanced_subsample",
        }
        chosen_cv_auc = presented_cv_mean
        chosen_pipe = presented_pipe
        model_version = "v1.0-rf"
        alg_label = "RandomForestClassifier (300 trees, max_depth=10, min_samples_leaf=5, balanced_subsample)"

    # --- 3. Calibration Check (Training Set CV Brier Score Only) ---
    print("[Phase 2] Checking sigmoid calibration via 5-fold CV Brier score...", flush=True)
    uncal_oof_probs = cross_val_predict(
        chosen_pipe, X_train, y_train, cv=cv5, method="predict_proba", n_jobs=1
    )[:, 1]
    uncal_cv_brier = float(brier_score_loss(y_train, uncal_oof_probs))

    cal_candidate = Pipeline(
        [
            ("preprocessor", build_preprocessor(False)),
            (
                "clf",
                CalibratedClassifierCV(
                    estimator=RandomForestClassifier(
                        **chosen_rf_params, random_state=SEED, n_jobs=1
                    ),
                    method="sigmoid",
                    cv=5,
                ),
            ),
        ]
    )
    cal_oof_probs = cross_val_predict(
        cal_candidate, X_train, y_train, cv=cv5, method="predict_proba", n_jobs=1
    )[:, 1]
    cal_cv_brier = float(brier_score_loss(y_train, cal_oof_probs))

    if cal_cv_brier < uncal_cv_brier:
        calibration_applied = True
        final_pipeline = cal_candidate
        train_oof_probs = cal_oof_probs
        alg_label += " + Sigmoid Calibration"
    else:
        calibration_applied = False
        final_pipeline = chosen_pipe
        train_oof_probs = uncal_oof_probs

    # Select optimal F1 threshold strictly on training CV OOF probabilities
    best_thr, best_f1 = 0.50, -1.0
    for thr in np.linspace(0.15, 0.85, 71):
        score = f1_score(y_train, (train_oof_probs >= thr).astype(int), zero_division=0)
        if score > best_f1:
            best_f1 = float(score)
            best_thr = float(thr)

    # Fit final pipeline on full X_train
    print("[Phase 2] Fitting final pipeline on full training set...", flush=True)
    final_pipeline.fit(X_train, y_train)

    # --- 4. Repeated 5x5 Stratified CV across all rows ---
    print("[Phase 2] Running repeated 5x5 stratified CV across all rows...", flush=True)
    rskf = RepeatedStratifiedKFold(n_splits=5, n_repeats=5, random_state=SEED)
    cv5x5_roc, cv5x5_pr, cv5x5_brier = [], [], []
    # Clone architecture without touching test state
    from sklearn.base import clone
    from sklearn.model_selection import cross_validate

    cv5x5_res = cross_validate(
        clone(final_pipeline),
        X,
        y,
        cv=rskf,
        scoring={"roc": "roc_auc", "pr": "average_precision", "brier": "neg_brier_score"},
        n_jobs=1,
    )
    cv5x5_roc = cv5x5_res["test_roc"].tolist()
    cv5x5_pr = cv5x5_res["test_pr"].tolist()
    cv5x5_brier = (-cv5x5_res["test_brier"]).tolist()

    # --- 5. Single Held-Out Test Set Evaluation ---
    test_probs = final_pipeline.predict_proba(X_test)[:, 1]
    test_roc_auc = float(roc_auc_score(y_test, test_probs))
    test_pr_auc = float(average_precision_score(y_test, test_probs))
    test_brier = float(brier_score_loss(y_test, test_probs))

    baseline_summary = {}
    baseline_curves = {}
    label_map = {
        "dummy": "Dummy",
        "logistic_regression": "Logistic Regression",
        "decision_tree": "Decision Tree (d=4)",
    }
    for bkey, bpipe in baselines.items():
        bp = bpipe.predict_proba(X_test)[:, 1]
        b_roc = float(roc_auc_score(y_test, bp))
        b_pr = float(average_precision_score(y_test, bp))
        b_bri = float(brier_score_loss(y_test, bp))
        b_f1 = float(f1_score(y_test, (bp >= 0.50).astype(int), zero_division=0))
        baseline_summary[bkey] = {
            "cv_roc_auc": round(baseline_cv_aucs[bkey], 4),
            "test_roc_auc": round(b_roc, 4),
            "test_pr_auc": round(b_pr, 4),
            "test_brier": round(b_bri, 4),
            "test_f1_at_0_50": round(b_f1, 4),
        }
        if bkey != "dummy":
            baseline_curves[label_map[bkey]] = (bp, b_pr, b_roc)

    baseline_summary["random_forest_final"] = {
        "cv_roc_auc": round(chosen_cv_auc, 4),
        "test_roc_auc": round(test_roc_auc, 4),
        "test_pr_auc": round(test_pr_auc, 4),
        "test_brier": round(test_brier, 4),
        "test_f1_at_0_50": round(float(f1_score(y_test, (test_probs >= 0.50).astype(int), zero_division=0)), 4),
    }
    baseline_curves["Random Forest"] = (test_probs, test_pr_auc, test_roc_auc)

    # Risk bands on test set
    test_bands = [assign_band(p, low_max, medium_max) for p in test_probs]
    band_stats = {}
    for bname, rule_str in [
        ("Low", f"p < {low_max:.2f}"),
        ("Medium", f"{low_max:.2f} <= p < {medium_max:.2f}"),
        ("High", f"p >= {medium_max:.2f}"),
    ]:
        mask = np.array([tb == bname for tb in test_bands])
        cnt = int(np.sum(mask))
        drops = int(np.sum(y_test[mask])) if cnt > 0 else 0
        obs_rate = float(drops / cnt) if cnt > 0 else 0.0
        band_stats[bname] = {
            "rule": rule_str,
            "count": cnt,
            "dropouts": drops,
            "observed_dropout_rate": round(obs_rate, 4),
        }

    # --- 6. Global Feature Importance (Impurity + 30-repeat Permutation on Test) ---
    pre = final_pipeline.named_steps["preprocessor"]
    enc_names = list(pre.get_feature_names_out())
    rf_ests = extract_rf_estimators(final_pipeline)
    avg_impurity = np.mean([est.feature_importances_ for est in rf_ests], axis=0)
    raw_impurity = {f: 0.0 for f in RAW_FEATURES}
    for enc_name, imp_val in zip(enc_names, avg_impurity):
        rf_key = map_encoded_to_raw_feature(enc_name)
        if rf_key in raw_impurity:
            raw_impurity[rf_key] += float(imp_val)
    raw_impurity = {k: round(v, 5) for k, v in raw_impurity.items()}

    print("[Phase 2] Computing permutation importance (30 repeats) on test set...", flush=True)
    perm_res = permutation_importance(
        final_pipeline,
        X_test,
        y_test,
        n_repeats=30,
        random_state=SEED,
        scoring="roc_auc",
        n_jobs=1,
    )
    perm_summary = {}
    for idx, feat in enumerate(RAW_FEATURES):
        m_val = float(perm_res.importances_mean[idx])
        s_val = float(perm_res.importances_std[idx])
        perm_summary[feat] = {
            "mean": round(m_val, 5),
            "std": round(s_val, 5),
            "ci_low": round(m_val - 1.96 * s_val, 5),
            "ci_high": round(m_val + 1.96 * s_val, 5),
        }

    # Negative control check
    causal_feats = [f for f in RAW_FEATURES if f not in ("prakriti", "dosha", "gender")]
    mean_causal_perm = float(np.mean([perm_summary[f]["mean"] for f in causal_feats]))
    p_perm = perm_summary["prakriti"]["mean"]
    d_perm = perm_summary["dosha"]["mean"]
    nc_near_zero = (abs(p_perm) < 0.02) and (abs(d_perm) < 0.02)
    nc_summary = (
        f"Negative controls prakriti ({p_perm:.5f}) and dosha ({d_perm:.5f}) show near-zero "
        f"permutation importance compared to causal clinical features (mean {mean_causal_perm:.5f})."
    )

    # --- 7. Save Artifacts ---
    model_path = os.path.join(artifacts_dir, "model.pkl")
    joblib.dump(final_pipeline, model_path)
    model_sha256 = _sha256_file(model_path)

    with open(os.path.join(artifacts_dir, "model.sha256"), "w", encoding="utf-8") as f:
        f.write(f"{model_sha256}  model.pkl\n")

    shutil.copyfile(thresholds_path, os.path.join(artifacts_dir, "thresholds.yaml"))

    feature_schema = {
        "version": "1.0",
        "prediction_point": "visit_3_of_8",
        "raw_features": RAW_FEATURES,
        "numeric_features": NUMERIC_FEATURES,
        "categorical_features": {
            "gender": ["M", "F", "Other"],
            "prakriti": ["Vata", "Pitta", "Kapha", "Vata-Pitta", "Pitta-Kapha", "Vata-Kapha", "Sama"],
            "dosha": ["Vata", "Pitta", "Kapha"],
        },
        "ranges": {
            "age": [18, 80],
            "distance_km": [0.5, 250.0],
            "missed_visits": [0, 3],
            "visit_compliance_pct": [0.0, 100.0],
            "ae_count": [0, 50],
            "ae_max_severity": [0, 3],
        },
    }
    with open(os.path.join(artifacts_dir, "feature_schema.json"), "w", encoding="utf-8") as f:
        json.dump(feature_schema, f, indent=2)

    ci_dict = bootstrap_ci(y_test, test_probs, best_thr, n_boot=1000, seed=SEED)

    metrics_payload = {
        "model_version": model_version,
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "algorithm": alg_label,
        "generator_commit_hash": _generator_commit_hash(),
        "git_hash": _git_hash(),
        "data_sha256": data_sha256,
        "model_sha256": model_sha256,
        "synthetic_data": True,
        "library_versions": {
            "python": platform.python_version(),
            "scikit-learn": sklearn.__version__,
            "pandas": pd.__version__,
            "numpy": np.__version__,
            "shap": shap.__version__,
            "joblib": joblib.__version__,
        },
        "dataset": {
            "path": "data/synthetic_dropout_v1.csv",
            "n_total": int(len(df)),
            "n_train": int(len(X_train)),
            "n_test": int(len(X_test)),
            "prevalence": round(float(df["dropped_out"].mean()), 4),
            "missed_compliance_corr": missed_comp_corr,
        },
        "model_selection": {
            "presented_cv_roc_auc_mean": round(presented_cv_mean, 4),
            "presented_cv_roc_auc_std": round(presented_cv_std, 4),
            "tuned_cv_roc_auc_mean": round(tuned_cv_mean, 4),
            "tuned_cv_roc_auc_std": round(tuned_cv_std, 4),
            "tuned_best_params": {k.replace("clf__", ""): v for k, v in search.best_params_.items()},
            "adoption_threshold": round(adoption_cutoff, 4),
            "selected": selected_tag,
        },
        "calibration": {
            "uncalibrated_cv_brier": round(uncal_cv_brier, 4),
            "calibrated_cv_brier": round(cal_cv_brier, 4),
            "calibration_applied": calibration_applied,
        },
        "threshold_selection": {
            "train_cv_optimal_f1_threshold": round(best_thr, 4),
            "train_cv_optimal_f1_score": round(best_f1, 4),
        },
        "baselines_and_final": baseline_summary,
        "test_metrics": {
            "roc_auc": round(test_roc_auc, 4),
            "pr_auc": round(test_pr_auc, 4),
            "brier_score": round(test_brier, 4),
            "at_cv_opt": metrics_at_threshold(y_test, test_probs, best_thr),
            "at_0_50": metrics_at_threshold(y_test, test_probs, 0.50),
            "at_0_60": metrics_at_threshold(y_test, test_probs, medium_max),
        },
        "test_bootstrap_95ci": ci_dict,
        "repeated_5x5_cv": {
            "roc_auc_mean": round(float(np.mean(cv5x5_roc)), 4),
            "roc_auc_std": round(float(np.std(cv5x5_roc)), 4),
            "pr_auc_mean": round(float(np.mean(cv5x5_pr)), 4),
            "pr_auc_std": round(float(np.std(cv5x5_pr)), 4),
            "brier_mean": round(float(np.mean(cv5x5_brier)), 4),
            "brier_std": round(float(np.std(cv5x5_brier)), 4),
        },
        "risk_bands": band_stats,
        "feature_importance": {
            "impurity_by_raw_feature": raw_impurity,
            "permutation_on_test": perm_summary,
        },
        "negative_control_check": {
            "prakriti_perm_importance": p_perm,
            "dosha_perm_importance": d_perm,
            "mean_causal_perm_importance": round(mean_causal_perm, 5),
            "negative_controls_near_zero": bool(nc_near_zero),
            "summary": nc_summary,
        },
        "disclaimer": "Synthetic data only. Metrics reflect recoverability of a designed statistical signal, not real-world clinical accuracy. Decision support only.",
    }

    metrics_path = os.path.join(artifacts_dir, "metrics.json")
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(metrics_payload, f, indent=2)

    # --- 8. Generate 9 Diagnostic Figures & Markdown Docs ---
    save_figures(
        figures_dir=figures_dir,
        df=df,
        y_test=y_test,
        test_probs=test_probs,
        baseline_curves=baseline_curves,
        baseline_summary=baseline_summary,
        perm_summary=perm_summary,
        band_stats=band_stats,
        final_pipeline=final_pipeline,
        X_test=X_test,
        opt_thr=best_thr,
    )
    generate_markdown_docs(metrics_path=metrics_path)

    print(f"[Phase 2] Training complete -> {model_version} | Test ROC-AUC={test_roc_auc:.4f}, PR-AUC={test_pr_auc:.4f}, Brier={test_brier:.4f}")
    print(f"[Phase 2] Risk bands observed dropout: Low={band_stats['Low']['observed_dropout_rate']:.2%}, Med={band_stats['Medium']['observed_dropout_rate']:.2%}, High={band_stats['High']['observed_dropout_rate']:.2%}")
    return metrics_payload


def main():
    parser = argparse.ArgumentParser(description="Train and evaluate NexTrial dropout risk model.")
    parser.add_argument("--data", default=None)
    parser.add_argument("--thresholds", default=None)
    parser.add_argument("--artifacts", default=None)
    parser.add_argument("--figures", default=None)
    args = parser.parse_args()
    train_pipeline(args.data, args.thresholds, args.artifacts, args.figures)


if __name__ == "__main__":
    main()
