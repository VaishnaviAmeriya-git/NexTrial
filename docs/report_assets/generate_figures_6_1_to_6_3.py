"""
Generate A4 Landscape (300 DPI) Composite Model Evaluation Figure (Figures 6.1 - 6.3)
for the NexTrial B.Tech Minor Project Report.

Strict Integrity Policy:
- Does NOT modify model.pkl, model.sha256, thresholds, datasets, or metrics.json.
- Verifies model.pkl SHA-256 checksum against ml-service/artifacts/model.sha256.
- Verifies exact numeric parity with ml-service/artifacts/metrics.json (seed=42, N=400 test split)
  before plotting ROC and Precision-Recall curves.
"""

import hashlib
import json
import os
import sys

import joblib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Patch
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    average_precision_score,
    precision_recall_curve,
    roc_auc_score,
    roc_curve,
)
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.tree import DecisionTreeClassifier

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ML_DIR = os.path.join(REPO_ROOT, "ml-service")
ARTIFACTS_DIR = os.path.join(ML_DIR, "artifacts")
DATA_PATH = os.path.join(ML_DIR, "data", "synthetic_dropout_v1.csv")
METRICS_PATH = os.path.join(ARTIFACTS_DIR, "metrics.json")
MODEL_PATH = os.path.join(ARTIFACTS_DIR, "model.pkl")
SHA_PATH = os.path.join(ARTIFACTS_DIR, "model.sha256")
OUT_IMAGE = os.path.join(os.path.dirname(__file__), "Figures_6_1_to_6_3_Model_Evaluation.png")

SEED = 42
NUMERIC_FEATURES = [
    "age",
    "distance_km",
    "missed_visits",
    "visit_compliance_pct",
    "ae_count",
    "ae_max_severity",
]
CATEGORICAL_FEATURES = ["gender", "prakriti", "dosha"]
RAW_FEATURES = [
    "age",
    "gender",
    "distance_km",
    "prakriti",
    "dosha",
    "missed_visits",
    "visit_compliance_pct",
    "ae_count",
    "ae_max_severity",
]


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _build_preprocessor(scale_numeric: bool = False) -> ColumnTransformer:
    num_t = StandardScaler() if scale_numeric else "passthrough"
    return ColumnTransformer(
        transformers=[
            ("num", num_t, NUMERIC_FEATURES),
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), CATEGORICAL_FEATURES),
        ],
        remainder="drop",
    )


def load_verified_data_and_curves():
    # 1. Verify artifact checksums and load metrics.json
    with open(METRICS_PATH, "r", encoding="utf-8") as f:
        metrics = json.load(f)

    with open(SHA_PATH, "r", encoding="utf-8") as f:
        expected_model_sha = f.read().split()[0].strip()
    actual_model_sha = _sha256_file(MODEL_PATH)
    if actual_model_sha != expected_model_sha:
        raise RuntimeError(f"model.pkl SHA-256 mismatch: {actual_model_sha} != {expected_model_sha}")

    actual_data_sha = _sha256_file(DATA_PATH)
    with open(DATA_PATH, "rb") as f:
        lf_data_sha = hashlib.sha256(f.read().replace(b"\r\n", b"\n")).hexdigest()
    if metrics["data_sha256"] not in (actual_data_sha, lf_data_sha):
        raise RuntimeError(f"Dataset SHA-256 mismatch: {actual_data_sha} / {lf_data_sha} != {metrics['data_sha256']}")

    # 2. Reconstruct exact stratified 80/20 split (seed=42)
    df = pd.read_csv(DATA_PATH)
    X = df[RAW_FEATURES].copy()
    y = df["dropped_out"].values.astype(int)
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.20, stratify=y, random_state=SEED
    )

    # 3. Load unmodified trained Random Forest (v1.0-rf)
    rf_pipeline = joblib.load(MODEL_PATH)
    rf_probs = rf_pipeline.predict_proba(X_test)[:, 1]

    # 4. Reconstruct exact deterministic baselines from ml-service/src/train.py
    lr_pipeline = Pipeline([
        ("preprocessor", _build_preprocessor(True)),
        ("clf", LogisticRegression(class_weight="balanced", max_iter=1000, random_state=SEED)),
    ])
    lr_pipeline.fit(X_train, y_train)
    lr_probs = lr_pipeline.predict_proba(X_test)[:, 1]

    dt_pipeline = Pipeline([
        ("preprocessor", _build_preprocessor(False)),
        ("clf", DecisionTreeClassifier(max_depth=4, class_weight="balanced", random_state=SEED)),
    ])
    dt_pipeline.fit(X_train, y_train)
    dt_probs = dt_pipeline.predict_proba(X_test)[:, 1]

    dummy_pipeline = Pipeline([
        ("preprocessor", _build_preprocessor(False)),
        ("clf", DummyClassifier(strategy="most_frequent")),
    ])
    dummy_pipeline.fit(X_train, y_train)
    dummy_probs = dummy_pipeline.predict_proba(X_test)[:, 1]

    # 5. Strictly verify exact 4-decimal parity with ml-service/artifacts/metrics.json
    b = metrics["baselines_and_final"]
    checks = [
        ("dummy", dummy_probs),
        ("logistic_regression", lr_probs),
        ("decision_tree", dt_probs),
        ("random_forest_final", rf_probs),
    ]
    for key, probs in checks:
        roc_val = round(float(roc_auc_score(y_test, probs)), 4)
        pr_val = round(float(average_precision_score(y_test, probs)), 4)
        if roc_val != b[key]["test_roc_auc"] or pr_val != b[key]["test_pr_auc"]:
            raise RuntimeError(
                f"Metric mismatch for {key}: computed=({roc_val}, {pr_val}) "
                f"vs metrics.json=({b[key]['test_roc_auc']}, {b[key]['test_pr_auc']})"
            )

    print("Parity Check PASSED: Computed N=400 curves match metrics.json to 4 decimal places.")
    return metrics, y_test, {
        "logistic_regression": lr_probs,
        "decision_tree": dt_probs,
        "random_forest_final": rf_probs,
    }


def render_composite(metrics, y_test, probs_map):
    b = metrics["baselines_and_final"]
    prevalence_pct = float(metrics["dataset"]["prevalence"])  # 0.2495 (24.95%)

    # Consistent model color palette across ALL panels
    NAVY = "#1F3A5F"
    TEXT_DARK = "#1B1F23"
    TEXT_MUTED = "#4A5560"
    GRID_GRAY = "#D0D7DE"

    COLORS = {
        "dummy": "#64748B",               # Neutral Slate Gray
        "logistic_regression": "#2B6CB0", # Restrained Academic Blue
        "decision_tree": "#D97706",       # Restrained Academic Orange
        "random_forest_final": "#1E7B45", # Restrained Academic Green
    }

    plt.rcParams.update({
        "font.family": "sans-serif",
        "font.sans-serif": ["DejaVu Sans", "Arial", "Helvetica"],
        "axes.edgecolor": "#B8C4D0",
        "axes.linewidth": 0.9,
        "figure.facecolor": "#FFFFFF",
        "axes.facecolor": "#FFFFFF",
    })

    # A4 Landscape: 11.69 x 8.27 inches @ 300 DPI (3507 x 2481 px)
    fig = plt.figure(figsize=(11.69, 8.27), dpi=300, facecolor="#FFFFFF")

    # Report Header
    fig.text(
        0.5,
        0.955,
        "NexTrial Dropout Risk Model Evaluation — Held-Out Synthetic Test Set (N = 400)",
        ha="center",
        va="top",
        fontsize=14,
        fontweight="bold",
        color=NAVY,
    )
    fig.text(
        0.5,
        0.922,
        "Comparative Benchmark, ROC Discrimination, and Precision–Recall Performance at Visit 3 of 8 (v1.0-rf)",
        ha="center",
        va="top",
        fontsize=9.5,
        color=TEXT_MUTED,
    )

    # Top thin navy divider line under title block
    line_ax = fig.add_axes([0.045, 0.896, 0.91, 0.002], frameon=False)
    line_ax.set_xticks([])
    line_ax.set_yticks([])
    line_ax.axhline(0.5, color=NAVY, lw=1.2)

    # GridSpec: 3 clearly separated horizontal panels across middle of A4 Landscape page
    gs = fig.add_gridspec(
        1,
        3,
        left=0.06,
        right=0.97,
        top=0.835,
        bottom=0.255,
        wspace=0.29,
    )

    # ------------------------------------------------------------------
    # PANEL A — Figure 6.1: Model Benchmark Comparison
    # ------------------------------------------------------------------
    ax_a = fig.add_subplot(gs[0, 0])
    keys_order = ["dummy", "decision_tree", "random_forest_final", "logistic_regression"]
    short_names = [
        "Dummy\nClassifier",
        "Decision\nTree (d=4)",
        "Random Forest\n(v1.0-rf)",
        "Logistic\nRegression",
    ]
    roc_vals = [b[k]["test_roc_auc"] for k in keys_order]
    pr_vals = [b[k]["test_pr_auc"] for k in keys_order]
    x = np.arange(len(keys_order))
    w = 0.35

    for idx, k in enumerate(keys_order):
        c = COLORS[k]
        b_roc = ax_a.bar(
            x[idx] - w / 2,
            roc_vals[idx],
            width=w,
            color=c,
            edgecolor=c,
            linewidth=0.9,
            zorder=3,
        )
        b_pr = ax_a.bar(
            x[idx] + w / 2,
            pr_vals[idx],
            width=w,
            color=c,
            alpha=0.45,
            edgecolor=c,
            linewidth=1.1,
            hatch="///",
            zorder=3,
        )
        roc_label = "0.500" if roc_vals[idx] == 0.5 else f"{roc_vals[idx]:.4f}"
        pr_label = "0.250" if pr_vals[idx] == 0.25 else f"{pr_vals[idx]:.4f}"
        ax_a.text(
            x[idx] - w / 2 - 0.01,
            roc_vals[idx] + 0.015,
            roc_label,
            ha="center",
            va="bottom",
            fontsize=6.8,
            fontweight="bold",
            color=TEXT_DARK,
        )
        ax_a.text(
            x[idx] + w / 2 + 0.03,
            pr_vals[idx] + 0.015,
            pr_label,
            ha="center",
            va="bottom",
            fontsize=6.8,
            fontweight="bold",
            color=TEXT_DARK,
        )

    ax_a.set_xticks(x)
    ax_a.set_xticklabels(short_names, fontsize=8.0, color=TEXT_DARK)
    ax_a.set_ylim(0.0, 0.96)
    ax_a.set_ylabel("Evaluation Score", fontsize=9.0, fontweight="bold", color=TEXT_DARK)
    ax_a.set_title("Panel A: Benchmark Comparison", fontsize=10.5, fontweight="bold", color=NAVY, pad=10)
    ax_a.grid(axis="y", color=GRID_GRAY, linestyle="-", linewidth=0.6, alpha=0.7, zorder=0)
    ax_a.spines["top"].set_visible(False)
    ax_a.spines["right"].set_visible(False)
    ax_a.tick_params(axis="y", labelsize=8.0)

    metric_legend = [
        Patch(facecolor="#475569", edgecolor="#475569", label="Solid Bar: Test ROC-AUC"),
        Patch(facecolor="#475569", alpha=0.45, edgecolor="#475569", hatch="///", label="Hatched Bar: Test PR-AUC"),
    ]
    ax_a.legend(handles=metric_legend, loc="upper left", fontsize=7.5, frameon=True, edgecolor=GRID_GRAY)

    # Caption A below Panel A
    ax_a.text(
        0.5,
        -0.23,
        "Figure 6.1. Model benchmark comparison\non the held-out test set.",
        transform=ax_a.transAxes,
        ha="center",
        va="top",
        fontsize=8.5,
        fontweight="bold",
        color=NAVY,
        linespacing=1.3,
    )

    # ------------------------------------------------------------------
    # PANEL B — Figure 6.2: ROC Curve
    # ------------------------------------------------------------------
    ax_b = fig.add_subplot(gs[0, 1])
    curve_models = [
        ("logistic_regression", "Logistic Regression"),
        ("random_forest_final", "Random Forest (v1.0-rf)"),
        ("decision_tree", "Decision Tree (d=4)"),
    ]
    for key, label in curve_models:
        probs = probs_map[key]
        fpr, tpr, _ = roc_curve(y_test, probs)
        auc_v = b[key]["test_roc_auc"]
        lw = 2.2 if key == "random_forest_final" else 1.85
        ax_b.plot(
            fpr,
            tpr,
            color=COLORS[key],
            lw=lw,
            label=f"{label} (AUC = {auc_v:.4f})",
            zorder=4 if key == "random_forest_final" else 3,
        )

    ax_b.plot([0, 1], [0, 1], linestyle="--", color=COLORS["dummy"], lw=1.4, label="Chance Baseline (AUC = 0.500)", zorder=2)
    ax_b.set_xlim(-0.02, 1.02)
    ax_b.set_ylim(-0.02, 1.03)
    ax_b.set_xlabel("False Positive Rate (1 − Specificity)", fontsize=9.0, fontweight="bold", color=TEXT_DARK)
    ax_b.set_ylabel("True Positive Rate (Sensitivity)", fontsize=9.0, fontweight="bold", color=TEXT_DARK)
    ax_b.set_title("Panel B: Receiver Operating Characteristic", fontsize=10.5, fontweight="bold", color=NAVY, pad=10)
    ax_b.grid(color=GRID_GRAY, linestyle="-", linewidth=0.6, alpha=0.7, zorder=0)
    ax_b.spines["top"].set_visible(False)
    ax_b.spines["right"].set_visible(False)
    ax_b.tick_params(labelsize=8.0)
    ax_b.legend(loc="lower right", fontsize=7.3, frameon=True, edgecolor=GRID_GRAY)

    ax_b.text(
        0.5,
        -0.23,
        "Figure 6.2. ROC curves on the\nheld-out test set.",
        transform=ax_b.transAxes,
        ha="center",
        va="top",
        fontsize=8.5,
        fontweight="bold",
        color=NAVY,
        linespacing=1.3,
    )

    # ------------------------------------------------------------------
    # PANEL C — Figure 6.3: Precision–Recall Curve
    # ------------------------------------------------------------------
    ax_c = fig.add_subplot(gs[0, 2])
    for key, label in curve_models:
        probs = probs_map[key]
        prec, rec, _ = precision_recall_curve(y_test, probs)
        pr_v = b[key]["test_pr_auc"]
        lw = 2.2 if key == "random_forest_final" else 1.85
        ax_c.plot(
            rec,
            prec,
            color=COLORS[key],
            lw=lw,
            label=f"{label} (PR-AUC = {pr_v:.4f})",
            zorder=4 if key == "random_forest_final" else 3,
        )

    ax_c.axhline(
        prevalence_pct,
        linestyle="--",
        color=COLORS["dummy"],
        lw=1.4,
        label=f"No-Skill Baseline ({prevalence_pct * 100:.2f}% prevalence)",
        zorder=2,
    )
    ax_c.set_xlim(-0.02, 1.02)
    ax_c.set_ylim(0.15, 1.03)
    ax_c.set_xlabel("Recall (Sensitivity)", fontsize=9.0, fontweight="bold", color=TEXT_DARK)
    ax_c.set_ylabel("Precision (Positive Predictive Value)", fontsize=9.0, fontweight="bold", color=TEXT_DARK)
    ax_c.set_title("Panel C: Precision–Recall Curve", fontsize=10.5, fontweight="bold", color=NAVY, pad=10)
    ax_c.grid(color=GRID_GRAY, linestyle="-", linewidth=0.6, alpha=0.7, zorder=0)
    ax_c.spines["top"].set_visible(False)
    ax_c.spines["right"].set_visible(False)
    ax_c.tick_params(labelsize=8.0)
    ax_c.legend(loc="upper right", fontsize=7.2, frameon=True, edgecolor=GRID_GRAY)

    ax_c.text(
        0.5,
        -0.23,
        "Figure 6.3. Precision\u2013Recall curves\non the held-out test set.",
        transform=ax_c.transAxes,
        ha="center",
        va="top",
        fontsize=8.5,
        fontweight="bold",
        color=NAVY,
        linespacing=1.3,
    )

    # Bottom Synthetic-Data Footnote Box
    fig.text(
        0.5,
        0.052,
        "Note: All results are based on a synthetic held-out test dataset (N=400); these results do not establish clinical validity.\n"
        "Source: ml-service/artifacts/metrics.json & ml-service/artifacts/model.pkl (NexTrial v1.0-rf, calibrated Random Forest + deterministic baselines, Visit 3 of 8 cutoff).",
        ha="center",
        va="center",
        fontsize=8.2,
        style="italic",
        color=TEXT_MUTED,
        bbox=dict(boxstyle="round,pad=0.45", facecolor="#F5F7FA", edgecolor="#D0D7DE", linewidth=0.8),
    )

    fig.savefig(OUT_IMAGE, dpi=300, facecolor="#FFFFFF")
    plt.close(fig)
    print(f"Saved composite figure to: {OUT_IMAGE}")


if __name__ == "__main__":
    metrics, y_test, probs_map = load_verified_data_and_curves()
    render_composite(metrics, y_test, probs_map)
