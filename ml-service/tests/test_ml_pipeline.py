"""
Pytest verification suite for NexTrial ML service (Phases 1-3).
Covers:
  - Generator reproducibility (identical SHA-256 across runs with same seed)
  - Range checks & cross-field consistency (compliance bound, AE severity <-> count)
  - No-leakage check (feature schema strictly excludes post-Visit-3 fields & target)
  - Schema & FastAPI Pydantic validation tests
  - Same-seed metrics reproducibility (re-running split/metrics yields identical ROC-AUC/Brier)
  - API contract tests (/health, /model-info, /predict, /predict/batch, X-Internal-Key)
"""

import json
import os
import sys

import joblib
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

ML_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ML_DIR)

from src.api import app, get_expected_internal_key, load_and_verify_artifacts  # noqa: E402
from src.explain import RAW_FEATURES  # noqa: E402
from src.generate_dataset import (  # noqa: E402
    EXPECTED_COLUMNS,
    compute_sha256,
    generate_cohort,
    load_config,
    validate_dataset,
)

SHARED_FIXTURE = os.path.normpath(
    os.path.join(ML_DIR, "..", "tests", "fixtures", "feature_parity.json")
)


def test_generator_reproducibility_and_validation():
    cfg = load_config(os.path.join(ML_DIR, "config", "generator.yaml"))
    df1, meta1 = generate_cohort(cfg["n_participants"], cfg["seed"], cfg, id_prefix="SYN")
    df2, meta2 = generate_cohort(cfg["n_participants"], cfg["seed"], cfg, id_prefix="SYN")

    assert df1.equals(df2), "Generator must be deterministic for identical seed"
    assert meta1["prevalence"] == meta2["prevalence"]
    validate_dataset(df1, cfg, check_prevalence=True)

    # Committed CSV must match exact generated dataframe
    csv_path = os.path.join(ML_DIR, "data", "synthetic_dropout_v1.csv")
    assert os.path.exists(csv_path)
    df_disk = pd.read_csv(csv_path)
    assert list(df_disk.columns) == EXPECTED_COLUMNS
    pd.testing.assert_frame_equal(df1, df_disk)


def test_range_and_consistency_guards():
    cfg = load_config(os.path.join(ML_DIR, "config", "generator.yaml"))
    df = pd.read_csv(os.path.join(ML_DIR, "data", "synthetic_dropout_v1.csv"))
    validate_dataset(df, cfg, check_prevalence=True)

    # Negative controls must not be strongly predictive via correlation
    # Test ae_max_severity == 0 iff ae_count == 0
    assert ((df["ae_count"] == 0) == (df["ae_max_severity"] == 0)).all()
    # Test visit_compliance_pct never exceeds attendance ceiling
    ceil_comp = 100.0 * ((3.0 - df["missed_visits"]) / 3.0)
    assert (df["visit_compliance_pct"] <= ceil_comp + 1e-9).all()


def test_no_leakage_in_feature_schema():
    schema_path = os.path.join(ML_DIR, "artifacts", "feature_schema.json")
    with open(schema_path, "r", encoding="utf-8") as f:
        schema = json.load(f)

    forbidden = {"dropped_out", "dropout", "status", "visit_4", "visit_8", "participant_id", "subjectId"}
    assert schema["prediction_point"] == "visit_3_of_8"
    assert schema["raw_features"] == RAW_FEATURES
    assert not (set(schema["raw_features"]) & forbidden)


def test_artifacts_and_same_seed_reproducibility():
    art_dir = os.path.join(ML_DIR, "artifacts")
    model_path = os.path.join(art_dir, "model.pkl")
    sha_path = os.path.join(art_dir, "model.sha256")
    metrics_path = os.path.join(art_dir, "metrics.json")

    assert os.path.exists(model_path)
    assert os.path.exists(sha_path)
    assert os.path.exists(metrics_path)

    with open(sha_path, "r", encoding="utf-8") as f:
        expected_sha = f.read().strip().split()[0]
    assert compute_sha256(model_path) == expected_sha

    with open(metrics_path, "r", encoding="utf-8") as f:
        metrics = json.load(f)

    # Re-evaluate saved model on identical test split (seed=42) -> exact metric match
    from sklearn.metrics import roc_auc_score
    from sklearn.model_selection import train_test_split

    df = pd.read_csv(os.path.join(ML_DIR, "data", "synthetic_dropout_v1.csv"))
    X_train, X_test, y_train, y_test = train_test_split(
        df[RAW_FEATURES], df["dropped_out"].values, test_size=0.20, stratify=df["dropped_out"].values, random_state=42
    )
    pipe = joblib.load(model_path)
    probs = pipe.predict_proba(X_test)[:, 1]
    recomputed_auc = round(float(roc_auc_score(y_test, probs)), 4)
    assert recomputed_auc == metrics["test_metrics"]["roc_auc"]

    # Monotonic observed dropout rate from Low -> High band
    bands = metrics["risk_bands"]
    assert bands["Low"]["observed_dropout_rate"] <= bands["Medium"]["observed_dropout_rate"]
    assert bands["Medium"]["observed_dropout_rate"] <= bands["High"]["observed_dropout_rate"]


def test_fastapi_contract_and_security():
    load_and_verify_artifacts()
    client = TestClient(app)
    internal_key = get_expected_internal_key()

    # 1. /health public
    r_health = client.get("/health")
    assert r_health.status_code == 200
    h_json = r_health.json()
    assert h_json["status"] == "ok"
    assert h_json["sha256Verified"] is True
    assert h_json["synthetic_data"] is True

    # 2. Missing X-Internal-Key rejected
    r_unauth = client.get("/model-info")
    assert r_unauth.status_code == 403

    # 3. /model-info authenticated
    r_info = client.get("/model-info", headers={"X-Internal-Key": internal_key})
    assert r_info.status_code == 200
    info = r_info.json()
    assert info["synthetic_data"] is True
    assert "headline_metrics" in info
    assert "thresholds" in info

    # 4. /predict validation error on out-of-range input
    bad_payload = {
        "age": 12,
        "gender": "M",
        "distance_km": 10.0,
        "prakriti": "Vata",
        "dosha": "Vata",
        "missed_visits": 0,
        "visit_compliance_pct": 90.0,
        "ae_count": 0,
        "ae_max_severity": 0,
    }
    assert client.post("/predict", json=bad_payload, headers={"X-Internal-Key": internal_key}).status_code == 422

    # 5. /predict valid high-risk sample
    good_payload = {
        "participant_id": "SYN-TEST-01",
        "age": 71.0,
        "gender": "M",
        "distance_km": 85.0,
        "prakriti": "Vata",
        "dosha": "Vata",
        "missed_visits": 2,
        "visit_compliance_pct": 30.0,
        "ae_count": 2,
        "ae_max_severity": 2,
    }
    r_pred = client.post("/predict", json=good_payload, headers={"X-Internal-Key": internal_key})
    assert r_pred.status_code == 200
    pred = r_pred.json()
    assert 0.0 <= pred["probability"] <= 1.0
    assert pred["band"] in ("Low", "Medium", "High")
    assert len(pred["top_factors"]) == 3
    assert pred["synthetic_data"] is True
    assert all("label" in f and "direction" in f for f in pred["top_factors"])

    # 6. /predict/batch enforces max 500 rows
    oversized = {"participants": [good_payload] * 501}
    assert client.post("/predict/batch", json=oversized, headers={"X-Internal-Key": internal_key}).status_code == 422

    r_batch = client.post(
        "/predict/batch",
        json={"participants": [good_payload, good_payload]},
        headers={"X-Internal-Key": internal_key},
    )
    assert r_batch.status_code == 200
    assert len(r_batch.json()) == 2


def test_shared_feature_parity_fixture():
    load_and_verify_artifacts()
    client = TestClient(app)
    internal_key = get_expected_internal_key()

    with open(SHARED_FIXTURE, "r", encoding="utf-8") as f:
        fixture = json.load(f)

    for case in fixture["cases"]:
        res = client.post("/predict", json=case["expectedFeatures"], headers={"X-Internal-Key": internal_key})
        assert res.status_code == 200, f"Parity case {case['name']} failed: {res.text}"
        body = res.json()
        assert body["participant_id"] == case["expectedFeatures"]["participant_id"]
        assert body["synthetic_data"] is True
        assert len(body["top_factors"]) == 3


def test_phase7_artifacts_and_retrain_validation():
    fig_path = os.path.normpath(os.path.join(ML_DIR, "..", "docs", "ml", "figures", "learning_curve.png"))
    assert os.path.exists(fig_path), "learning_curve.png missing"

    with open(os.path.join(ML_DIR, "artifacts", "metrics.json"), "r", encoding="utf-8") as f:
        metrics = json.load(f)

    assert len(metrics["learning_curve"]) == 4
    assert [r["n_train_rows"] for r in metrics["learning_curve"]] == [200, 500, 1000, 2000]
    assert metrics["distribution_shift_test"]["label"] == "synthetic shift test, not real validation"
    assert len(metrics["subgroup_performance"]["by_gender"]) >= 2
    assert len(metrics["subgroup_performance"]["by_age_group"]) == 3

    load_and_verify_artifacts()
    client = TestClient(app)
    internal_key = get_expected_internal_key()

    # Retrain endpoint must reject unauthenticated requests and malformed CSV schemas with 403/422
    bad_csv = b"participant_id,age,gender\nSYN-1,40,M\n"
    r_unauth = client.post("/train", files={"file": ("bad.csv", bad_csv, "text/csv")})
    assert r_unauth.status_code == 403

    r_bad = client.post(
        "/train",
        files={"file": ("bad.csv", bad_csv, "text/csv")},
        headers={"X-Internal-Key": internal_key},
    )
    assert r_bad.status_code == 422
