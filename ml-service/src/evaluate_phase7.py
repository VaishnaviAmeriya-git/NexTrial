"""
Phase 7 Evaluation Extras (Optional Extension):
  1. Learning Curve at 200, 500, 1000, and 2000 training rows -> docs/ml/figures/learning_curve.png
  2. Distribution-Shift Robustness Test (500 rows, seed=43, median distance=18 km, ~30% prevalence)
     explicitly labelled "synthetic shift test, not real validation"
  3. Subgroup Performance Table by gender and age_group on the held-out test set (N=400)

Updates ml-service/artifacts/metrics.json and regenerates docs/ml/results.md cleanly.
"""

import copy
import json
import os
from typing import Any, Dict, List

import joblib
import matplotlib
import numpy as np
import pandas as pd
import yaml
from sklearn.base import clone
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score
from sklearn.model_selection import train_test_split

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from src.explain import RAW_FEATURES
from src.generate_docs import generate_markdown_docs
from src.generate_dataset import generate_cohort, load_config, validate_dataset

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(BASE_DIR)
SEED = 42


def _safe_roc_auc(y_true: np.ndarray, probs: np.ndarray):
    if len(np.unique(y_true)) < 2:
        return None
    return round(float(roc_auc_score(y_true, probs)), 4)


def _safe_pr_auc(y_true: np.ndarray, probs: np.ndarray):
    if np.sum(y_true) == 0:
        return None
    return round(float(average_precision_score(y_true, probs)), 4)


def compute_learning_curve(
    base_pipeline, cfg: Dict, figures_dir: str
) -> List[Dict[str, Any]]:
    """
    Evaluate validation ROC-AUC & PR-AUC at 200, 500, 1000, and 2000 training rows
    using frozen generator cohorts against an independent synthetic validation set (N=600).
    """
    val_df, _ = generate_cohort(600, seed=101, cfg=cfg, id_prefix="LCVAL")
    X_val = val_df[RAW_FEATURES]
    y_val = val_df["dropped_out"].values

    train_pool, _ = generate_cohort(2000, seed=102, cfg=cfg, id_prefix="LCTRN")
    sizes = [200, 500, 1000, 2000]
    records = []

    for sz in sizes:
        sub = train_pool.iloc[:sz]
        X_sub = sub[RAW_FEATURES]
        y_sub = sub["dropped_out"].values

        m = clone(base_pipeline)
        m.fit(X_sub, y_sub)
        tr_probs = m.predict_proba(X_sub)[:, 1]
        va_probs = m.predict_proba(X_val)[:, 1]

        records.append(
            {
                "n_train_rows": sz,
                "train_roc_auc": round(float(roc_auc_score(y_sub, tr_probs)), 4),
                "val_roc_auc": round(float(roc_auc_score(y_val, va_probs)), 4),
                "val_pr_auc": round(float(average_precision_score(y_val, va_probs)), 4),
                "val_brier": round(float(brier_score_loss(y_val, va_probs)), 4),
            }
        )

    # Plot 200 dpi PNG
    os.makedirs(figures_dir, exist_ok=True)
    fig, ax = plt.subplots(figsize=(7, 4.8))
    xs = [r["n_train_rows"] for r in records]
    tr_aucs = [r["train_roc_auc"] for r in records]
    va_aucs = [r["val_roc_auc"] for r in records]

    ax.plot(xs, tr_aucs, "o--", color="#2F6DB5", lw=2, label="Training ROC-AUC")
    ax.plot(xs, va_aucs, "s-", color="#1F3A5F", lw=2.5, label="Validation ROC-AUC (N=600)")
    for x_v, y_v in zip(xs, va_aucs):
        ax.text(x_v, y_v - 0.035, f"{y_v:.3f}", ha="center", fontsize=9, fontweight="bold", color="#1F3A5F")
    ax.set_xticks(xs)
    ax.set_ylim(0.50, 1.02)
    ax.set_title("Learning Curve (Validation ROC-AUC vs Training Sample Size)")
    ax.set_xlabel("Training Rows")
    ax.set_ylabel("ROC-AUC")
    ax.legend(loc="lower right")
    ax.grid(alpha=0.25)
    plt.tight_layout()
    plt.savefig(os.path.join(figures_dir, "learning_curve.png"), dpi=200)
    plt.close()

    return records


def compute_distribution_shift_test(
    model, cfg: Dict, low_max: float, medium_max: float
) -> Dict[str, Any]:
    """
    Synthetic distribution-shift robustness test:
      500 rows, seed 43, median distance ~18 km, prevalence ~30%.
    """
    shift_cfg = copy.deepcopy(cfg)
    shift_cfg["features"]["distance_km"]["median"] = 18.0
    # Tune intercept slightly so shifted prevalence lands around ~30%
    shift_cfg["latent_equation"]["intercept"] = -2.75

    shift_df, meta = generate_cohort(500, seed=43, cfg=shift_cfg, id_prefix="SHIFT")
    validate_dataset(shift_df, shift_cfg, check_prevalence=False)

    X_s = shift_df[RAW_FEATURES]
    y_s = shift_df["dropped_out"].values
    probs = model.predict_proba(X_s)[:, 1]

    bands = {}
    for bname, cond in [
        ("Low", probs < low_max),
        ("Medium", (probs >= low_max) & (probs < medium_max)),
        ("High", probs >= medium_max),
    ]:
        cnt = int(np.sum(cond))
        drops = int(np.sum(y_s[cond])) if cnt > 0 else 0
        bands[bname] = {
            "count": cnt,
            "dropouts": drops,
            "observed_dropout_rate": round(float(drops / cnt), 4) if cnt > 0 else 0.0,
        }

    return {
        "label": "synthetic shift test, not real validation",
        "seed": 43,
        "n_rows": 500,
        "median_distance_km": float(shift_df["distance_km"].median()),
        "observed_prevalence": round(float(y_s.mean()), 4),
        "roc_auc": round(float(roc_auc_score(y_s, probs)), 4),
        "pr_auc": round(float(average_precision_score(y_s, probs)), 4),
        "brier_score": round(float(brier_score_loss(y_s, probs)), 4),
        "risk_bands": bands,
    }


def compute_subgroup_performance(
    model, data_path: str
) -> Dict[str, List[Dict[str, Any]]]:
    """Evaluate model performance on the held-out test set (N=400) by gender & age_group."""
    df = pd.read_csv(data_path)
    _, X_test, _, y_test = train_test_split(
        df[RAW_FEATURES], df["dropped_out"].values, test_size=0.20, stratify=df["dropped_out"].values, random_state=SEED
    )
    probs = model.predict_proba(X_test)[:, 1]

    eval_df = X_test.copy()
    eval_df["y_true"] = y_test
    eval_df["prob"] = probs
    eval_df["age_group"] = pd.cut(
        eval_df["age"],
        bins=[17.9, 35.0, 55.0, 80.1],
        labels=["18-35", "36-55", "56-80"],
    )

    def summarize(group_col: str, order: List[str]) -> List[Dict[str, Any]]:
        rows = []
        for g in order:
            sub = eval_df[eval_df[group_col].astype(str) == g]
            n = len(sub)
            if n == 0:
                continue
            yt = sub["y_true"].values
            yp = sub["prob"].values
            rows.append(
                {
                    "subgroup": g,
                    "n": int(n),
                    "dropouts": int(np.sum(yt)),
                    "observed_rate": round(float(np.mean(yt)), 4),
                    "mean_predicted_prob": round(float(np.mean(yp)), 4),
                    "roc_auc": _safe_roc_auc(yt, yp),
                    "pr_auc": _safe_pr_auc(yt, yp),
                    "brier_score": round(float(brier_score_loss(yt, yp)), 4),
                }
            )
        return rows

    return {
        "by_gender": summarize("gender", ["F", "M", "Other"]),
        "by_age_group": summarize("age_group", ["18-35", "36-55", "56-80"]),
    }


def run_phase7() -> Dict[str, Any]:
    cfg = load_config(os.path.join(BASE_DIR, "config", "generator.yaml"))
    with open(os.path.join(BASE_DIR, "config", "thresholds.yaml"), "r", encoding="utf-8") as f:
        thr = yaml.safe_load(f)

    art_dir = os.path.join(BASE_DIR, "artifacts")
    figures_dir = os.path.join(REPO_ROOT, "docs", "ml", "figures")
    metrics_path = os.path.join(art_dir, "metrics.json")
    data_path = os.path.join(BASE_DIR, "data", "synthetic_dropout_v1.csv")

    model = joblib.load(os.path.join(art_dir, "model.pkl"))
    with open(metrics_path, "r", encoding="utf-8") as f:
        metrics = json.load(f)

    print("[Phase 7] Generating learning curve (200, 500, 1000, 2000 rows)...", flush=True)
    lc = compute_learning_curve(model, cfg, figures_dir)

    print("[Phase 7] Running distribution-shift robustness test (seed 43, N=500)...", flush=True)
    shift = compute_distribution_shift_test(
        model, cfg, float(thr["bands"]["low_max"]), float(thr["bands"]["medium_max"])
    )

    print("[Phase 7] Computing test-set subgroup metrics by gender & age group...", flush=True)
    subgroups = compute_subgroup_performance(model, data_path)

    metrics["learning_curve"] = lc
    metrics["distribution_shift_test"] = shift
    metrics["subgroup_performance"] = subgroups

    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2)

    generate_markdown_docs(metrics_path=metrics_path)
    print(
        f"[Phase 7] Complete -> Shift ROC-AUC={shift['roc_auc']} (prev={shift['observed_prevalence']:.2%}), "
        f"Learning curve @2000={lc[-1]['val_roc_auc']}"
    )
    return metrics


if __name__ == "__main__":
    run_phase7()
