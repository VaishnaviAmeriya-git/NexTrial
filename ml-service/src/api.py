"""
NexTrial FastAPI ML Inference Service (Phase 3).

- Loads calibrated/tuned RandomForest pipeline strictly from ml-service/artifacts/model.pkl
- Verifies SHA-256 checksum against ml-service/artifacts/model.sha256 on startup
- Enforces X-Internal-Key header on inference/metadata endpoints
- Validates features strictly with Pydantic (ranges, enums) and returns plain-language SHAP attributions
- Preserves backward compatibility with legacy NexTrial callers
"""

from contextlib import asynccontextmanager
import hashlib
import io
import json
import logging
import os
import tempfile
from typing import Any, Dict, List, Literal, Optional, Union

import joblib
import pandas as pd
import yaml
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator

from src.explain import RAW_FEATURES, build_explainers, explain_batch_predictions, explain_single_prediction
from src.generate_dataset import load_config as load_generator_config, validate_dataset
from src.train import train_pipeline

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("nextrial-ml-api")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTIFACTS_DIR = os.path.join(BASE_DIR, "artifacts")
MODEL_PATH = os.path.join(ARTIFACTS_DIR, "model.pkl")
SHA_PATH = os.path.join(ARTIFACTS_DIR, "model.sha256")
METRICS_PATH = os.path.join(ARTIFACTS_DIR, "metrics.json")
THRESHOLDS_PATH = os.path.join(ARTIFACTS_DIR, "thresholds.yaml")
SCHEMA_PATH = os.path.join(ARTIFACTS_DIR, "feature_schema.json")

DEFAULT_INTERNAL_KEY = "nextrial-internal-ml-dev-key-change-me"


def get_expected_internal_key() -> str:
    return os.environ.get("ML_INTERNAL_KEY") or DEFAULT_INTERNAL_KEY


def verify_internal_key(x_internal_key: Optional[str] = Header(default=None, alias="X-Internal-Key")) -> None:
    expected = get_expected_internal_key()
    if not x_internal_key or x_internal_key != expected:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or missing X-Internal-Key header",
        )


def _compute_sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


class MLState:
    def __init__(self):
        self.model = None
        self.explainers = None
        self.metrics: Dict[str, Any] = {}
        self.thresholds: Dict[str, Any] = {"bands": {"low_max": 0.30, "medium_max": 0.60}}
        self.feature_schema: Dict[str, Any] = {}
        self.sha256_verified: bool = False
        self.model_sha256: Optional[str] = None


state = MLState()


def load_and_verify_artifacts(artifacts_dir: str = ARTIFACTS_DIR) -> None:
    """Load artifacts strictly from ml-service/artifacts and verify model.sha256."""
    model_path = os.path.join(artifacts_dir, "model.pkl")
    sha_path = os.path.join(artifacts_dir, "model.sha256")
    metrics_path = os.path.join(artifacts_dir, "metrics.json")
    thresholds_path = os.path.join(artifacts_dir, "thresholds.yaml")
    schema_path = os.path.join(artifacts_dir, "feature_schema.json")

    if not os.path.exists(model_path) or not os.path.exists(sha_path):
        raise RuntimeError(f"Missing model.pkl or model.sha256 in {artifacts_dir}")

    with open(sha_path, "r", encoding="utf-8") as f:
        expected_hash = f.read().strip().split()[0].lower()

    actual_hash = _compute_sha256(model_path).lower()
    if actual_hash != expected_hash:
        state.sha256_verified = False
        raise RuntimeError(
            f"SHA-256 verification failed for {model_path}: expected {expected_hash}, got {actual_hash}"
        )

    state.model = joblib.load(model_path)
    state.model_sha256 = actual_hash
    state.sha256_verified = True
    state.explainers = build_explainers(state.model)

    if os.path.exists(metrics_path):
        with open(metrics_path, "r", encoding="utf-8") as f:
            state.metrics = json.load(f)
    if os.path.exists(thresholds_path):
        with open(thresholds_path, "r", encoding="utf-8") as f:
            state.thresholds = yaml.safe_load(f)
    if os.path.exists(schema_path):
        with open(schema_path, "r", encoding="utf-8") as f:
            state.feature_schema = json.load(f)

    logger.info("Loaded & SHA-256 verified model %s (%s)", state.metrics.get("model_version"), actual_hash[:12])


@asynccontextmanager
async def lifespan(app_instance: FastAPI):
    load_and_verify_artifacts()
    yield


app = FastAPI(
    title="NexTrial ML Service (Internal)",
    description="Synthetic-data participant dropout risk predictor at Visit 3 of 8 with SHAP explanations.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class PredictRequest(BaseModel):
    participant_id: Optional[str] = Field(default=None)
    age: float = Field(..., ge=18.0, le=80.0)
    gender: Literal["M", "F", "Other"]
    distance_km: float = Field(..., ge=0.5, le=250.0)
    prakriti: Literal["Vata", "Pitta", "Kapha", "Vata-Pitta", "Pitta-Kapha", "Vata-Kapha", "Sama"] = "Sama"
    dosha: Literal["Vata", "Pitta", "Kapha"] = "Vata"
    missed_visits: int = Field(..., ge=0, le=3)
    visit_compliance_pct: float = Field(..., ge=0.0, le=100.0)
    ae_count: int = Field(..., ge=0, le=50)
    ae_max_severity: int = Field(..., ge=0, le=3)

    @model_validator(mode="before")
    @classmethod
    def normalize_legacy_aliases(cls, data: Any) -> Any:
        """Accept legacy payload keys (sex, missed_visits_so_far, participantId) cleanly."""
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if "participant_id" not in out and "participantId" in out:
            out["participant_id"] = out["participantId"]
        if "gender" not in out and "sex" in out:
            sex_map = {"Male": "M", "Female": "F", "Other": "Other", "M": "M", "F": "F"}
            out["gender"] = sex_map.get(out["sex"], out["sex"])
        if "missed_visits" not in out and "missed_visits_so_far" in out:
            out["missed_visits"] = out["missed_visits_so_far"]
        if "prakriti" in out and isinstance(out["prakriti"], str):
            p_map = {
                "vata": "Vata",
                "pitta": "Pitta",
                "kapha": "Kapha",
                "vata-pitta": "Vata-Pitta",
                "pitta-kapha": "Pitta-Kapha",
                "vata-kapha": "Vata-Kapha",
                "sama": "Sama",
            }
            out["prakriti"] = p_map.get(out["prakriti"].lower(), out["prakriti"])
        return out

    @model_validator(mode="after")
    def validate_clinical_consistency(self) -> "PredictRequest":
        if (self.ae_count == 0 and self.ae_max_severity != 0) or (self.ae_count > 0 and self.ae_max_severity == 0):
            raise ValueError("ae_max_severity must be 0 if and only if ae_count is 0")
        max_comp = 100.0 * ((3.0 - self.missed_visits) / 3.0)
        if self.visit_compliance_pct > max_comp + 0.05:
            raise ValueError(
                f"visit_compliance_pct ({self.visit_compliance_pct}) cannot exceed attendance limit ({max_comp:.1f}%)"
            )
        return self


class BatchPredictRequest(BaseModel):
    participants: List[PredictRequest] = Field(..., min_length=1, max_length=500)


class FactorOut(BaseModel):
    feature: str
    label: str
    value: Union[float, int, str]
    contribution: float
    direction: str


class PredictResponse(BaseModel):
    participant_id: Optional[str] = None
    probability: float
    band: str
    top_factors: List[FactorOut]
    model_version: str
    synthetic_data: bool = True
    explanation_method: str
    suggested_actions: List[str]
    # Backward compatibility keys for existing callers
    participantId: Optional[str] = None
    topFactors: List[FactorOut]
    modelVersion: str
    suggestedActions: List[str]


def _band_and_actions(prob: float) -> tuple[str, List[str]]:
    bands = state.thresholds.get("bands", {})
    low_max = float(bands.get("low_max", 0.30))
    medium_max = float(bands.get("medium_max", 0.60))

    if prob >= medium_max:
        return "High", [
            "Initiate coordinator telephone outreach within 24 hours.",
            "Evaluate travel support or tele-follow-up options for upcoming visits.",
            "Review any Visit 1-3 adverse events with the Investigator.",
        ]
    if prob >= low_max:
        return "Medium", [
            "Send reminder 48 hours before Visit 4.",
            "Confirm participant transport and visit timing convenience.",
        ]
    return "Low", [
        "Maintain standard protocol visit schedule.",
    ]


def _score_row(req: PredictRequest) -> PredictResponse:
    if state.model is None or not state.sha256_verified:
        raise HTTPException(status_code=503, detail="Verified ML model is not loaded")

    row = pd.DataFrame(
        [
            {
                "age": float(req.age),
                "gender": req.gender,
                "distance_km": float(req.distance_km),
                "prakriti": req.prakriti,
                "dosha": req.dosha,
                "missed_visits": int(req.missed_visits),
                "visit_compliance_pct": float(req.visit_compliance_pct),
                "ae_count": int(req.ae_count),
                "ae_max_severity": int(req.ae_max_severity),
            }
        ],
        columns=RAW_FEATURES,
    )

    prob = float(state.model.predict_proba(row)[0, 1])
    band, actions = _band_and_actions(prob)

    raw_imp = state.metrics.get("feature_importance", {}).get("impurity_by_raw_feature")
    factors_raw, method = explain_single_prediction(
        state.model,
        state.explainers,
        row,
        global_importances=raw_imp,
        top_k=3,
    )
    factors = [FactorOut(**f) for f in factors_raw]
    m_ver = state.metrics.get("model_version", "v1.0-rf")

    return PredictResponse(
        participant_id=req.participant_id,
        probability=round(prob, 4),
        band=band,
        top_factors=factors,
        model_version=m_ver,
        synthetic_data=True,
        explanation_method=method,
        suggested_actions=actions,
        participantId=req.participant_id,
        topFactors=factors,
        modelVersion=m_ver,
        suggestedActions=actions,
    )


@app.get("/health")
def health_check():
    return {
        "status": "ok" if (state.model is not None and state.sha256_verified) else "degraded",
        "service": "NexTrial ML Dropout Risk Service",
        "modelLoaded": state.model is not None,
        "sha256Verified": state.sha256_verified,
        "modelVersion": state.metrics.get("model_version", "unavailable"),
        "synthetic_data": True,
    }


@app.get("/model-info", dependencies=[Depends(verify_internal_key)])
def get_model_info():
    if not state.metrics:
        raise HTTPException(status_code=503, detail="Model metrics unavailable")

    ds = state.metrics.get("dataset", {})
    tm = state.metrics.get("test_metrics", {})
    headline = {
        "roc_auc": tm.get("roc_auc"),
        "pr_auc": tm.get("pr_auc"),
        "brier_score": tm.get("brier_score"),
        "f1_at_0_50": tm.get("at_0_50", {}).get("f1"),
        # Backward compatibility aliases for existing UI
        "rocAuc": tm.get("roc_auc"),
        "prAuc": tm.get("pr_auc"),
        "brierScore": tm.get("brier_score"),
    }
    return {
        "model_version": state.metrics.get("model_version"),
        "modelVersion": state.metrics.get("model_version"),
        "algorithm": state.metrics.get("algorithm"),
        "trained_at": state.metrics.get("trained_at"),
        "n_train": ds.get("n_train"),
        "prevalence": ds.get("prevalence"),
        "headline_metrics": headline,
        "metrics": headline,
        "thresholds": state.thresholds,
        "risk_bands": state.metrics.get("risk_bands"),
        "negative_control_check": state.metrics.get("negative_control_check"),
        "data_sha256": state.metrics.get("data_sha256"),
        "model_sha256": state.model_sha256,
        "synthetic_data": True,
        "disclaimer": state.metrics.get(
            "disclaimer",
            "Synthetic data only. Decision support only, not a clinical decision.",
        ),
    }


@app.post("/predict", response_model=PredictResponse, dependencies=[Depends(verify_internal_key)])
def predict(req: PredictRequest):
    return _score_row(req)


@app.post("/predict/batch", response_model=List[PredictResponse], dependencies=[Depends(verify_internal_key)])
def predict_batch(req: BatchPredictRequest):
    if state.model is None or not state.sha256_verified:
        raise HTTPException(status_code=503, detail="Verified ML model is not loaded")

    batch_df = pd.DataFrame(
        [
            {
                "age": float(p.age),
                "gender": p.gender,
                "distance_km": float(p.distance_km),
                "prakriti": p.prakriti,
                "dosha": p.dosha,
                "missed_visits": int(p.missed_visits),
                "visit_compliance_pct": float(p.visit_compliance_pct),
                "ae_count": int(p.ae_count),
                "ae_max_severity": int(p.ae_max_severity),
            }
            for p in req.participants
        ],
        columns=RAW_FEATURES,
    )

    probs = state.model.predict_proba(batch_df)[:, 1]
    raw_imp = state.metrics.get("feature_importance", {}).get("impurity_by_raw_feature")
    all_factors, method = explain_batch_predictions(
        state.model,
        state.explainers,
        batch_df,
        global_importances=raw_imp,
        top_k=3,
    )
    m_ver = state.metrics.get("model_version", "v1.0-rf")

    responses = []
    for p_req, prob_val, factors_raw in zip(req.participants, probs, all_factors):
        prob = float(prob_val)
        band, actions = _band_and_actions(prob)
        factors = [FactorOut(**f) for f in factors_raw]
        responses.append(
            PredictResponse(
                participant_id=p_req.participant_id,
                probability=round(prob, 4),
                band=band,
                top_factors=factors,
                model_version=m_ver,
                synthetic_data=True,
                explanation_method=method,
                suggested_actions=actions,
                participantId=p_req.participant_id,
                topFactors=factors,
                modelVersion=m_ver,
                suggestedActions=actions,
            )
        )
    return responses


@app.post("/train", dependencies=[Depends(verify_internal_key)])
async def retrain_from_csv(file: UploadFile = File(...)):
    """
    Internal schema-validated retrain-from-CSV endpoint (Phase 7 optional).
    Validates uploaded CSV columns, ranges, AE consistency, and compliance ceiling
    before training and atomically reloading artifacts + SHA-256 checksum.
    """
    if not file.filename or not file.filename.lower().endswith(".csv"):
        raise HTTPException(status_code=422, detail="Uploaded file must be a .csv file")

    raw_bytes = await file.read()
    try:
        df = pd.read_csv(io.BytesIO(raw_bytes))
        cfg = load_generator_config()
        validate_dataset(df, cfg, check_prevalence=False)
        if len(df) < 50:
            raise AssertionError("At least 50 rows required for stratified 5-fold CV retraining")
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"CSV schema/validation failed: {exc}")

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=".csv", mode="wb") as tf:
            tf.write(raw_bytes)
            tmp_path = tf.name
        metrics = train_pipeline(data_path=tmp_path)
        load_and_verify_artifacts()
        return {
            "status": "retrained",
            "model_version": metrics["model_version"],
            "n_rows": len(df),
            "test_roc_auc": metrics["test_metrics"]["roc_auc"],
            "synthetic_data": True,
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)
