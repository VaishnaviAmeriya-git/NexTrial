"""
NexTrial Synthetic Participant Dropout Dataset Generator (v1).

Generates reproducible synthetic trial cohorts observed strictly up to Visit 3 of 8:
  - data/synthetic_dropout_v1.csv (N=2000, seed=42)
  - data/demo_cohort_v1.csv (N=300, seed=7)
  - docs/ml/generator_report.md (automated summary statistics & correlation report)

All data is 100% synthetic. Prakriti and Dosha are negative-control features
with zero causal coefficient in the latent dropout equation.
"""

import argparse
import hashlib
import math
import os
import sys
from typing import Dict, Tuple

import numpy as np
import pandas as pd
import yaml

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(BASE_DIR)

EXPECTED_COLUMNS = [
    "participant_id",
    "age",
    "gender",
    "distance_km",
    "prakriti",
    "dosha",
    "missed_visits",
    "visit_compliance_pct",
    "ae_count",
    "ae_max_severity",
    "dropped_out",
]

PRAKRITI_DOMINANT_DOSHAS = {
    "Vata": ["Vata"],
    "Pitta": ["Pitta"],
    "Kapha": ["Kapha"],
    "Vata-Pitta": ["Vata", "Pitta"],
    "Pitta-Kapha": ["Pitta", "Kapha"],
    "Vata-Kapha": ["Vata", "Kapha"],
    "Sama": ["Vata", "Pitta", "Kapha"],
}


def load_config(config_path: str = None) -> Dict:
    if config_path is None:
        config_path = os.path.join(BASE_DIR, "config", "generator.yaml")
    with open(config_path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def compute_sha256(filepath: str) -> str:
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30.0, 30.0)))


def generate_cohort(
    n_participants: int,
    seed: int,
    cfg: Dict,
    id_prefix: str = "SYN",
) -> Tuple[pd.DataFrame, Dict]:
    """Generate a synthetic cohort and return (DataFrame, generation_metadata)."""
    rng = np.random.default_rng(seed)
    feat_cfg = cfg["features"]
    eq = cfg["latent_equation"]

    # Hidden unmeasured engagement factor (NOT exported as a feature)
    engagement = rng.normal(0.0, 1.0, size=n_participants)

    # 1. Age ~ N(48, 14) clipped [18, 80]
    age_cfg = feat_cfg["age"]
    age = np.clip(
        rng.normal(age_cfg["mean"], age_cfg["std"], size=n_participants),
        age_cfg["clip_min"],
        age_cfg["clip_max"],
    ).round(1)

    # 2. Gender (M ~48%, F ~50%, Other ~2%)
    g_cfg = feat_cfg["gender"]
    gender = rng.choice(g_cfg["categories"], size=n_participants, p=g_cfg["probs"])

    # 3. Distance (km) ~ Lognormal(median ~12 km), clipped [0.5, 250]
    d_cfg = feat_cfg["distance_km"]
    distance_km = np.clip(
        rng.lognormal(np.log(d_cfg["median"]), d_cfg["sigma"], size=n_participants),
        d_cfg["clip_min"],
        d_cfg["clip_max"],
    ).round(1)

    # 4. Prakriti (7 constitutional types)
    p_cfg = feat_cfg["prakriti"]
    prakriti = rng.choice(p_cfg["categories"], size=n_participants, p=p_cfg["probs"])

    # 5. Dosha imbalance at baseline (60% matching dominant prakriti dosha, else random)
    dosha_cats = feat_cfg["dosha"]["categories"]
    match_prob = feat_cfg["dosha"]["dominant_match_prob"]
    dosha = []
    for pr in prakriti:
        dom_list = PRAKRITI_DOMINANT_DOSHAS[pr]
        if pr == "Sama":
            dosha.append(rng.choice(dosha_cats))
        elif rng.random() < match_prob:
            dosha.append(rng.choice(dom_list))
        else:
            non_dom = [d for d in dosha_cats if d not in dom_list]
            dosha.append(rng.choice(non_dom) if non_dom else rng.choice(dosha_cats))
    dosha = np.array(dosha)

    # 6. Missed visits up to Visit 3 (0 to 3), influenced by distance & hidden engagement
    miss_logit = -2.20 + 0.012 * distance_km - 0.85 * engagement
    miss_prob = _sigmoid(miss_logit)
    missed_visits = rng.binomial(3, miss_prob)

    # 7. Visit compliance % up to Visit 3 (strictly bounded by attended visits)
    # compliance = 100 * ((3 - missed_visits) / 3) * task_completion_rate
    task_completion_rate = np.clip(
        0.86 + 0.08 * engagement + rng.normal(0.0, 0.06, size=n_participants),
        0.35,
        1.00,
    )
    raw_compliance = 100.0 * ((3.0 - missed_visits) / 3.0) * task_completion_rate
    # Floor to 1 decimal place so rounding never exceeds attendance ceiling
    visit_compliance_pct = np.floor(raw_compliance * 10.0) / 10.0

    # 8. Adverse events up to Visit 3
    ae_count = rng.poisson(feat_cfg["ae_count"]["poisson_lambda"], size=n_participants)
    ae_sev_probs = feat_cfg["ae_severity_probs"]
    ae_max_severity = np.zeros(n_participants, dtype=int)
    pos_mask = ae_count > 0
    ae_max_severity[pos_mask] = rng.choice(
        [1, 2, 3], size=int(np.sum(pos_mask)), p=ae_sev_probs
    )

    # 9. Latent logistic dropout score (NO prakriti/dosha effect; zero leakage)
    age_u = eq["age_u_shape_coeff"] * (
        ((age - eq["age_ref"]) / eq["age_scale"]) ** 2
    )
    noise = rng.normal(0.0, eq["gaussian_noise_std"], size=n_participants)

    latent_z = (
        eq["intercept"]
        + eq["distance_km_coeff"] * (distance_km - eq["distance_km_ref"])
        + eq["missed_visits_coeff"] * missed_visits
        + eq["visit_compliance_pct_coeff"]
        * (visit_compliance_pct - eq["visit_compliance_pct_ref"])
        + eq["ae_max_severity_coeff"] * ae_max_severity
        + eq["ae_count_coeff"] * ae_count
        + age_u
        + eq["hidden_engagement_coeff"] * engagement
        + noise
    )

    dropout_prob = _sigmoid(latent_z)
    dropped_out = (rng.random(n_participants) < dropout_prob).astype(int)

    # 10. Random label flips (5% behavioral noise)
    flip_rate = eq["random_label_flip_rate"]
    flip_mask = rng.random(n_participants) < flip_rate
    dropped_out[flip_mask] = 1 - dropped_out[flip_mask]

    df = pd.DataFrame(
        {
            "participant_id": [f"{id_prefix}-{i + 1:04d}" for i in range(n_participants)],
            "age": age,
            "gender": gender,
            "distance_km": distance_km,
            "prakriti": prakriti,
            "dosha": dosha,
            "missed_visits": missed_visits.astype(int),
            "visit_compliance_pct": visit_compliance_pct,
            "ae_count": ae_count.astype(int),
            "ae_max_severity": ae_max_severity.astype(int),
            "dropped_out": dropped_out.astype(int),
        }
    )

    meta = {
        "n_participants": int(n_participants),
        "seed": int(seed),
        "prevalence": float(df["dropped_out"].mean()),
        "label_flips_applied": int(np.sum(flip_mask)),
    }
    return df, meta


def validate_dataset(df: pd.DataFrame, cfg: Dict, check_prevalence: bool = True) -> None:
    """Strict validation assertions; raises AssertionError if any invariant fails."""
    assert list(df.columns) == EXPECTED_COLUMNS, f"Unexpected columns: {list(df.columns)}"
    assert not df.isna().any().any(), "Dataset contains missing values (NaN)"
    assert df["participant_id"].is_unique, "Duplicate participant_id values found"

    # Value range checks
    assert (df["age"] >= 18.0).all() and (df["age"] <= 80.0).all(), "Age out of [18, 80]"
    assert set(df["gender"]).issubset({"M", "F", "Other"}), "Invalid gender category"
    assert (df["distance_km"] >= 0.5).all() and (df["distance_km"] <= 250.0).all(), "Distance out of [0.5, 250]"
    valid_prakriti = {"Vata", "Pitta", "Kapha", "Vata-Pitta", "Pitta-Kapha", "Vata-Kapha", "Sama"}
    assert set(df["prakriti"]).issubset(valid_prakriti), "Invalid prakriti value"
    assert set(df["dosha"]).issubset({"Vata", "Pitta", "Kapha"}), "Invalid dosha value"
    assert df["missed_visits"].isin([0, 1, 2, 3]).all(), "missed_visits out of [0, 3]"
    assert (df["visit_compliance_pct"] >= 0.0).all() and (df["visit_compliance_pct"] <= 100.0).all(), "Compliance out of [0, 100]"
    assert (df["ae_count"] >= 0).all(), "Negative ae_count"
    assert df["ae_max_severity"].isin([0, 1, 2, 3]).all(), "ae_max_severity out of {0,1,2,3}"
    assert df["dropped_out"].isin([0, 1]).all(), "dropped_out not binary"

    # Cross-field consistency: ae_max_severity == 0 iff ae_count == 0
    zero_ae = df["ae_count"] == 0
    zero_sev = df["ae_max_severity"] == 0
    assert (zero_ae == zero_sev).all(), "ae_max_severity must be 0 iff ae_count is 0"

    # Attendance bound: compliance <= 100 * ((3 - missed_visits) / 3)
    max_allowed_compliance = 100.0 * ((3.0 - df["missed_visits"]) / 3.0)
    assert (df["visit_compliance_pct"] <= max_allowed_compliance + 1e-9).all(), (
        "visit_compliance_pct exceeds attendance upper bound 100*((3-missed_visits)/3)"
    )

    if check_prevalence:
        target = cfg["prevalence_target"]["target"]
        tol = cfg["prevalence_target"]["tolerance"]
        prev = float(df["dropped_out"].mean())
        assert (target - tol) <= prev <= (target + tol), (
            f"Prevalence {prev:.4f} outside target {target:.2f} +/- {tol:.2f}"
        )


def _df_to_markdown(df: pd.DataFrame) -> str:
    cols = [str(df.index.name or "")] + [str(c) for c in df.columns]
    header = "| " + " | ".join(cols) + " |"
    sep = "| " + " | ".join(["---"] + ["---:" for _ in df.columns]) + " |"
    rows = []
    for idx, row in df.iterrows():
        vals = [str(idx)] + [str(v) for v in row.values]
        rows.append("| " + " | ".join(vals) + " |")
    return "\n".join([header, sep] + rows)


def write_generator_report(
    main_df: pd.DataFrame,
    main_sha256: str,
    demo_df: pd.DataFrame,
    demo_sha256: str,
    cfg: Dict,
    report_path: str,
) -> None:
    os.makedirs(os.path.dirname(report_path), exist_ok=True)
    eq = cfg["latent_equation"]

    numeric_cols = [
        "age",
        "distance_km",
        "missed_visits",
        "visit_compliance_pct",
        "ae_count",
        "ae_max_severity",
        "dropped_out",
    ]
    summary_stats = main_df[numeric_cols].describe().T[["count", "mean", "std", "min", "50%", "max"]]
    corr = main_df[numeric_cols].corr().round(3)

    n_total = len(main_df)
    n_drop = int(main_df["dropped_out"].sum())
    n_stay = n_total - n_drop

    # Prakriti & Dosha dropout rates (verifying negative control)
    prakriti_rates = (
        main_df.groupby("prakriti")["dropped_out"]
        .agg(["count", "mean"])
        .rename(columns={"count": "Count", "mean": "Observed Dropout Rate"})
    )
    dosha_rates = (
        main_df.groupby("dosha")["dropped_out"]
        .agg(["count", "mean"])
        .rename(columns={"count": "Count", "mean": "Observed Dropout Rate"})
    )

    lines = [
        "# Synthetic Dropout Dataset Generator Report (v1)",
        "",
        "> **Synthetic Data Notice**: This dataset is 100% synthetically generated for academic ML pipeline evaluation (NexTrial / SIH PS 26046). It does not represent real patient or clinical trial outcomes.",
        "",
        "## 1. Artifact Checksums & Reproducibility",
        "",
        "| Dataset | Rows | Seed | Observed Dropout Prevalence | SHA-256 |",
        "| --- | ---: | ---: | ---: | --- |",
        f"| `ml-service/data/synthetic_dropout_v1.csv` | {n_total} | {cfg['seed']} | {main_df['dropped_out'].mean():.2%} ({n_drop}/{n_total}) | `{main_sha256}` |",
        f"| `ml-service/data/demo_cohort_v1.csv` | {len(demo_df)} | {cfg['demo_seed']} | {demo_df['dropped_out'].mean():.2%} ({int(demo_df['dropped_out'].sum())}/{len(demo_df)}) | `{demo_sha256}` |",
        "",
        "## 2. Class Balance (`synthetic_dropout_v1.csv`)",
        "",
        f"- **Retained (`dropped_out = 0`)**: {n_stay} ({n_stay / n_total:.2%})",
        f"- **Dropped Out (`dropped_out = 1`)**: {n_drop} ({n_drop / n_total:.2%})",
        "",
        "## 3. Summary Statistics (Numeric Features)",
        "",
        _df_to_markdown(summary_stats.round(3)),
        "",
        "## 4. Correlation Matrix",
        "",
        "> **Note on Feature Correlation**: `missed_visits` and `visit_compliance_pct` are negatively correlated by design (`r = {:.3f}`), because protocol task completion percentage is mathematically bounded by `(3 - missed_visits) / 3`.".format(
            corr.loc["missed_visits", "visit_compliance_pct"]
        ),
        "",
        _df_to_markdown(corr),
        "",
        "## 5. Latent Logistic Equation & Coefficients (`config/generator.yaml`)",
        "",
        "At Visit 3 of 8, the latent log-odds $z_i$ for participant $i$ is computed strictly from pre-Visit-3 variables plus an unmeasured hidden `engagement` factor ($E_i \\sim \\mathcal{N}(0, 1)$) and Gaussian noise:",
        "",
        "$$z_i = \\beta_0 + \\beta_d (\\text{distance} - 12) + \\beta_m \\text{missed\\_visits} + \\beta_c (\\text{compliance} - 75) + \\beta_s \\text{ae\\_max\\_severity} + \\beta_a \\text{ae\\_count} + \\beta_{u} \\left(\\frac{\\text{age} - 48}{14}\\right)^2 + \\beta_e E_i + \\epsilon_i$$",
        "",
        "| Parameter | Value | Clinical / Simulation Rationale |",
        "| --- | ---: | --- |",
        f"| `intercept` ($\\beta_0$) | {eq['intercept']} | Tuned to achieve ~25% target dropout prevalence after noise and 5% label flips. |",
        f"| `distance_km_coeff` ($\\beta_d$) | {eq['distance_km_coeff']} | Greater travel distance increases logistical burden and dropout log-odds. |",
        f"| `missed_visits_coeff` ($\\beta_m$) | {eq['missed_visits_coeff']} | Early missed visits (Visits 1–3) strongly signal disengagement. |",
        f"| `visit_compliance_pct_coeff` ($\\beta_c$) | {eq['visit_compliance_pct_coeff']} | Higher protocol task compliance reduces dropout probability. |",
        f"| `ae_max_severity_coeff` ($\\beta_s$) | {eq['ae_max_severity_coeff']} | More severe adverse events raise patient discontinuation risk. |",
        f"| `ae_count_coeff` ($\\beta_a$) | {eq['ae_count_coeff']} | Repeated early adverse events add cumulative treatment burden. |",
        f"| `age_u_shape_coeff` ($\\beta_u$) | {eq['age_u_shape_coeff']} | U-shaped age effect centered at 48 years; younger and older subjects have modestly elevated dropout risk. |",
        f"| `hidden_engagement_coeff` ($\\beta_e$) | {eq['hidden_engagement_coeff']} | Unobserved intrinsic participant motivation (influences missed visits, compliance, and dropout so classes are non-separable). |",
        f"| `gaussian_noise_std` | {eq['gaussian_noise_std']} | Latent behavioral variance. |",
        f"| `random_label_flip_rate` | {eq['random_label_flip_rate']} | 5% random label noise reflecting unpredictable real-world relocations/events. |",
        f"| `prakriti_coeff` / `dosha_coeff` | {eq['prakriti_coeff']} / {eq['dosha_coeff']} | **Negative controls**: intentionally zero causal effect on dropout. |",
        "",
        "## 6. Negative-Control Verification (`prakriti` & `dosha`)",
        "",
        "**Statement**: `prakriti` and `dosha` have **no built-in effect** (`coeff = 0.0`) on `dropped_out` in `generate_dataset.py`. Any minor variation across categories is purely sampling variance:",
        "",
        "### Observed Dropout Rate by `prakriti`",
        _df_to_markdown(prakriti_rates.assign(**{"Observed Dropout Rate": prakriti_rates["Observed Dropout Rate"].map(lambda x: f"{x:.2%}")})),
        "",
        "### Observed Dropout Rate by `dosha`",
        _df_to_markdown(dosha_rates.assign(**{"Observed Dropout Rate": dosha_rates["Observed Dropout Rate"].map(lambda x: f"{x:.2%}")})),
        "",
    ]

    with open(report_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def main():
    parser = argparse.ArgumentParser(description="Generate NexTrial synthetic dropout datasets (v1).")
    parser.add_argument("--config", default=None, help="Path to generator.yaml")
    parser.add_argument("--verify-reproducibility", action="store_true", help="Re-run and assert identical SHA-256")
    args = parser.parse_args()

    cfg = load_config(args.config)

    main_path = os.path.join(BASE_DIR, cfg["paths"]["main_dataset"])
    demo_path = os.path.join(BASE_DIR, cfg["paths"]["demo_dataset"])
    report_path = os.path.normpath(os.path.join(BASE_DIR, cfg["paths"]["report_path"]))

    os.makedirs(os.path.dirname(main_path), exist_ok=True)
    os.makedirs(os.path.dirname(demo_path), exist_ok=True)

    # Generate main dataset (N=2000, seed=42)
    main_df, main_meta = generate_cohort(
        n_participants=cfg["n_participants"],
        seed=cfg["seed"],
        cfg=cfg,
        id_prefix="SYN",
    )
    validate_dataset(main_df, cfg, check_prevalence=True)
    main_df.to_csv(main_path, index=False, lineterminator="\n")
    main_sha = compute_sha256(main_path)

    # Reproducibility self-check if requested
    if args.verify_reproducibility:
        main_df_2, _ = generate_cohort(
            n_participants=cfg["n_participants"],
            seed=cfg["seed"],
            cfg=cfg,
            id_prefix="SYN",
        )
        assert main_df.equals(main_df_2), "Generator is NOT deterministic for identical seed!"
        tmp_path = main_path + ".tmp"
        main_df_2.to_csv(tmp_path, index=False, lineterminator="\n")
        tmp_sha = compute_sha256(tmp_path)
        os.remove(tmp_path)
        assert main_sha == tmp_sha, f"SHA-256 mismatch on regeneration: {main_sha} != {tmp_sha}"

    # Generate demo cohort (N=300, seed=7) - never used for training
    demo_df, demo_meta = generate_cohort(
        n_participants=cfg["demo_n_participants"],
        seed=cfg["demo_seed"],
        cfg=cfg,
        id_prefix="DEMO",
    )
    validate_dataset(demo_df, cfg, check_prevalence=False)
    demo_df.to_csv(demo_path, index=False, lineterminator="\n")
    demo_sha = compute_sha256(demo_path)

    write_generator_report(main_df, main_sha, demo_df, demo_sha, cfg, report_path)

    print(
        f"[Phase 1] Main dataset: {main_path} (N={len(main_df)}, prevalence={main_meta['prevalence']:.2%}, sha256={main_sha[:12]}...)"
    )
    print(
        f"[Phase 1] Demo cohort:  {demo_path} (N={len(demo_df)}, prevalence={demo_meta['prevalence']:.2%}, sha256={demo_sha[:12]}...)"
    )
    print(f"[Phase 1] Report:       {report_path}")


if __name__ == "__main__":
    main()
