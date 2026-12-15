"""
Explainability utilities for NexTrial dropout risk model.

Computes per-participant SHAP TreeExplainer attributions aggregated back to the
9 raw clinical features, with plain-language descriptions and graceful fallback
to global permutation/impurity ranking if SHAP computation fails or exceeds budget.
"""

import logging
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import shap

logger = logging.getLogger("nextrial-explain")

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


def format_plain_label(feature: str, value: Any) -> str:
    """Return a plain-language clinical explanation label for a raw feature value."""
    if feature == "age":
        return f"Participant age {int(round(float(value)))} years"
    if feature == "gender":
        return f"Gender: {value}"
    if feature == "distance_km":
        return f"Lives {float(value):g} km from the site"
    if feature == "prakriti":
        return f"Prakriti constitution: {value}"
    if feature == "dosha":
        return f"Baseline dosha imbalance: {value}"
    if feature == "missed_visits":
        mv = int(round(float(value)))
        return f"Missed {mv} of first 3 visits" if mv > 0 else "Attended all first 3 visits (0 missed)"
    if feature == "visit_compliance_pct":
        return f"Visit task compliance {float(value):g}% up to Visit 3"
    if feature == "ae_count":
        ac = int(round(float(value)))
        return f"{ac} adverse event(s) reported by Visit 3" if ac > 0 else "No adverse events reported by Visit 3"
    if feature == "ae_max_severity":
        sev_map = {
            0: "No adverse event severity (0)",
            1: "Max adverse event severity: Mild (1)",
            2: "Max adverse event severity: Moderate (2)",
            3: "Max adverse event severity: Severe (3)",
        }
        return sev_map.get(int(round(float(value))), f"Max AE severity: {value}")
    return f"{feature}: {value}"


def extract_rf_estimators(pipeline) -> List[Any]:
    """Extract underlying RandomForestClassifier estimator(s) from a Pipeline."""
    clf = pipeline.named_steps.get("clf")
    if clf is None:
        return []
    # CalibratedClassifierCV holds calibrated_classifiers_ list
    if hasattr(clf, "calibrated_classifiers_") and clf.calibrated_classifiers_:
        return [cc.estimator for cc in clf.calibrated_classifiers_ if hasattr(cc, "estimator")]
    return [clf]


def map_encoded_to_raw_feature(encoded_name: str) -> str:
    """Map ColumnTransformer output name back to one of RAW_FEATURES."""
    # ColumnTransformer prefixes: "num__age" or "cat__prakriti_Vata-Pitta"
    clean = encoded_name.split("__", 1)[-1]
    for raw in RAW_FEATURES:
        if clean == raw or clean.startswith(raw + "_"):
            return raw
    return clean


def build_explainers(pipeline) -> List[shap.TreeExplainer]:
    """Build SHAP TreeExplainer instances for the fitted RF estimator(s)."""
    estimators = extract_rf_estimators(pipeline)
    explainers = []
    for est in estimators:
        explainers.append(shap.TreeExplainer(est))
    return explainers


def _shap_positive_class_vector(shap_output: Any) -> np.ndarray:
    """Normalize SHAP output across versions into 1D array for positive class (class 1)."""
    if isinstance(shap_output, list):
        # [class0_array(1, n_feat), class1_array(1, n_feat)]
        arr = np.asarray(shap_output[1] if len(shap_output) > 1 else shap_output[0])
        return arr[0]
    arr = np.asarray(shap_output)
    if arr.ndim == 3:
        # (n_samples, n_features, 2)
        return arr[0, :, 1]
    if arr.ndim == 2:
        return arr[0]
    return arr


def explain_single_prediction(
    pipeline,
    explainers: Optional[List[shap.TreeExplainer]],
    row_df: pd.DataFrame,
    global_importances: Optional[Dict[str, float]] = None,
    top_k: int = 3,
    timeout_sec: float = 0.75,
) -> Tuple[List[Dict[str, Any]], str]:
    """
    Compute top-k per-participant drivers using SHAP TreeExplainer aggregated by raw feature.
    Falls back to global-importance ranking if SHAP is unavailable or slow.
    Returns (factors_list, explanation_method).
    """
    t0 = time.perf_counter()
    raw_row = row_df.iloc[0]

    if explainers:
        try:
            pre = pipeline.named_steps["preprocessor"]
            X_enc = pre.transform(row_df)
            encoded_names = list(pre.get_feature_names_out())

            # Average SHAP across fold estimators if calibrated CV, else single RF
            per_enc_shap = np.zeros(X_enc.shape[1], dtype=float)
            for exp in explainers:
                if (time.perf_counter() - t0) > timeout_sec:
                    raise TimeoutError("SHAP explanation exceeded time budget")
                sv = exp.shap_values(X_enc)
                per_enc_shap += _shap_positive_class_vector(sv)
            per_enc_shap /= len(explainers)

            # Aggregate encoded SHAP values back to raw feature names
            raw_contrib: Dict[str, float] = {f: 0.0 for f in RAW_FEATURES}
            for enc_name, val in zip(encoded_names, per_enc_shap):
                raw_feat = map_encoded_to_raw_feature(enc_name)
                if raw_feat in raw_contrib:
                    raw_contrib[raw_feat] += float(val)

            ranked = sorted(
                raw_contrib.items(),
                key=lambda kv: abs(kv[1]),
                reverse=True,
            )[:top_k]

            factors = []
            for feat, contrib in ranked:
                val = raw_row[feat]
                val_out = float(val) if isinstance(val, (int, float, np.number)) else str(val)
                factors.append(
                    {
                        "feature": feat,
                        "label": format_plain_label(feat, val),
                        "value": val_out,
                        "contribution": round(float(contrib), 4),
                        "direction": "Increases risk" if contrib >= 0 else "Reduces risk",
                    }
                )
            return factors, "shap_tree_explainer"
        except Exception as exc:
            logger.warning("SHAP explanation fallback triggered: %s", exc)

    # Fallback: global importance ranking with heuristic directional sign
    imp = global_importances or {
        "missed_visits": 0.30,
        "visit_compliance_pct": 0.28,
        "distance_km": 0.16,
        "ae_max_severity": 0.10,
        "age": 0.08,
        "ae_count": 0.05,
        "gender": 0.01,
        "prakriti": 0.01,
        "dosha": 0.01,
    }
    ranked_feats = sorted(RAW_FEATURES, key=lambda f: imp.get(f, 0.0), reverse=True)[:top_k]
    factors = []
    for feat in ranked_feats:
        val = raw_row[feat]
        val_out = float(val) if isinstance(val, (int, float, np.number)) else str(val)
        # Heuristic direction when SHAP unavailable
        increases = True
        if feat == "visit_compliance_pct" and float(val) >= 75.0:
            increases = False
        elif feat == "missed_visits" and float(val) == 0:
            increases = False
        elif feat in ("ae_count", "ae_max_severity") and float(val) == 0:
            increases = False
        elif feat == "distance_km" and float(val) <= 12.0:
            increases = False
        elif feat == "age" and 35.0 <= float(val) <= 60.0:
            increases = False

        signed_mag = float(imp.get(feat, 0.05)) * (1.0 if increases else -1.0)
        factors.append(
            {
                "feature": feat,
                "label": format_plain_label(feat, val),
                "value": val_out,
                "contribution": round(signed_mag, 4),
                "direction": "Increases risk" if increases else "Reduces risk",
            }
        )
    return factors, "global_importance_fallback"


def explain_batch_predictions(
    pipeline,
    explainers: Optional[List[shap.TreeExplainer]],
    batch_df: pd.DataFrame,
    global_importances: Optional[Dict[str, float]] = None,
    top_k: int = 3,
) -> Tuple[List[List[Dict[str, Any]]], str]:
    """Vectorized SHAP TreeExplainer attribution across a batch of rows."""
    n = len(batch_df)
    if n == 0:
        return [], "shap_tree_explainer"

    if explainers:
        try:
            pre = pipeline.named_steps["preprocessor"]
            X_enc = pre.transform(batch_df)
            encoded_names = list(pre.get_feature_names_out())

            # Use primary fold estimator in vectorized mode for sub-second batch throughput
            sv = explainers[0].shap_values(X_enc)
            if isinstance(sv, list):
                sv_pos = np.asarray(sv[1] if len(sv) > 1 else sv[0])
            elif isinstance(sv, np.ndarray) and sv.ndim == 3:
                sv_pos = sv[:, :, 1]
            else:
                sv_pos = np.asarray(sv)

            # Precompute column indices per raw feature
            raw_to_cols: Dict[str, List[int]] = {f: [] for f in RAW_FEATURES}
            for col_idx, enc_name in enumerate(encoded_names):
                rf = map_encoded_to_raw_feature(enc_name)
                if rf in raw_to_cols:
                    raw_to_cols[rf].append(col_idx)

            all_factors: List[List[Dict[str, Any]]] = []
            for i in range(n):
                raw_row = batch_df.iloc[i]
                row_sv = sv_pos[i]
                raw_contrib = {
                    f: float(np.sum(row_sv[cols])) if cols else 0.0
                    for f, cols in raw_to_cols.items()
                }
                ranked = sorted(raw_contrib.items(), key=lambda kv: abs(kv[1]), reverse=True)[:top_k]
                factors = []
                for feat, contrib in ranked:
                    val = raw_row[feat]
                    val_out = float(val) if isinstance(val, (int, float, np.number)) else str(val)
                    factors.append(
                        {
                            "feature": feat,
                            "label": format_plain_label(feat, val),
                            "value": val_out,
                            "contribution": round(float(contrib), 4),
                            "direction": "Increases risk" if contrib >= 0 else "Reduces risk",
                        }
                    )
                all_factors.append(factors)
            return all_factors, "shap_tree_explainer"
        except Exception as exc:
            logger.warning("Batch SHAP fallback triggered: %s", exc)

    # Fallback row-by-row using global importance
    out = []
    method = "global_importance_fallback"
    for i in range(n):
        f_list, method = explain_single_prediction(
            pipeline, None, batch_df.iloc[[i]], global_importances=global_importances, top_k=top_k
        )
        out.append(f_list)
    return out, method
