# Synthetic Dropout Dataset Generator Report (v1)

> **Synthetic Data Notice**: This dataset is 100% synthetically generated for academic ML pipeline evaluation (NexTrial / SIH PS 26046). It does not represent real patient or clinical trial outcomes.

## 1. Artifact Checksums & Reproducibility

| Dataset | Rows | Seed | Observed Dropout Prevalence | SHA-256 |
| --- | ---: | ---: | ---: | --- |
| `ml-service/data/synthetic_dropout_v1.csv` | 2000 | 42 | 24.95% (499/2000) | `e2c6a0f319e9da0c911e71404453ebd7c4123a7695e327ed854b1a11e4fe538e` |
| `ml-service/data/demo_cohort_v1.csv` | 300 | 7 | 22.67% (68/300) | `0192aeb461bda1113452a5ad2d51e85a455acf0efc840226de7b84f24a371c5d` |

## 2. Class Balance (`synthetic_dropout_v1.csv`)

- **Retained (`dropped_out = 0`)**: 1501 (75.05%)
- **Dropped Out (`dropped_out = 1`)**: 499 (24.95%)

## 3. Summary Statistics (Numeric Features)

|  | count | mean | std | min | 50% | max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| age | 2000.0 | 48.21 | 13.642 | 18.0 | 48.2 | 80.0 |
| distance_km | 2000.0 | 16.952 | 16.91 | 0.9 | 11.4 | 197.3 |
| missed_visits | 2000.0 | 0.464 | 0.694 | 0.0 | 0.0 | 3.0 |
| visit_compliance_pct | 2000.0 | 72.882 | 22.929 | 0.0 | 80.2 | 100.0 |
| ae_count | 2000.0 | 0.678 | 0.819 | 0.0 | 0.0 | 5.0 |
| ae_max_severity | 2000.0 | 0.749 | 0.901 | 0.0 | 0.0 | 3.0 |
| dropped_out | 2000.0 | 0.25 | 0.433 | 0.0 | 0.0 | 1.0 |

## 4. Correlation Matrix

> **Note on Feature Correlation**: `missed_visits` and `visit_compliance_pct` are negatively correlated by design (`r = -0.941`), because protocol task completion percentage is mathematically bounded by `(3 - missed_visits) / 3`.

|  | age | distance_km | missed_visits | visit_compliance_pct | ae_count | ae_max_severity | dropped_out |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| age | 1.0 | 0.046 | 0.031 | -0.019 | 0.018 | 0.029 | 0.01 |
| distance_km | 0.046 | 1.0 | 0.114 | -0.097 | 0.004 | 0.006 | 0.128 |
| missed_visits | 0.031 | 0.114 | 1.0 | -0.941 | 0.016 | 0.003 | 0.457 |
| visit_compliance_pct | -0.019 | -0.097 | -0.941 | 1.0 | 0.001 | 0.002 | -0.452 |
| ae_count | 0.018 | 0.004 | 0.016 | 0.001 | 1.0 | 0.695 | 0.08 |
| ae_max_severity | 0.029 | 0.006 | 0.003 | 0.002 | 0.695 | 1.0 | 0.096 |
| dropped_out | 0.01 | 0.128 | 0.457 | -0.452 | 0.08 | 0.096 | 1.0 |

## 5. Latent Logistic Equation & Coefficients (`config/generator.yaml`)

At Visit 3 of 8, the latent log-odds $z_i$ for participant $i$ is computed strictly from pre-Visit-3 variables plus an unmeasured hidden `engagement` factor ($E_i \sim \mathcal{N}(0, 1)$) and Gaussian noise:

$$z_i = \beta_0 + \beta_d (\text{distance} - 12) + \beta_m \text{missed\_visits} + \beta_c (\text{compliance} - 75) + \beta_s \text{ae\_max\_severity} + \beta_a \text{ae\_count} + \beta_{u} \left(\frac{\text{age} - 48}{14}\right)^2 + \beta_e E_i + \epsilon_i$$

| Parameter | Value | Clinical / Simulation Rationale |
| --- | ---: | --- |
| `intercept` ($\beta_0$) | -3.48 | Tuned to achieve ~25% target dropout prevalence after noise and 5% label flips. |
| `distance_km_coeff` ($\beta_d$) | 0.022 | Greater travel distance increases logistical burden and dropout log-odds. |
| `missed_visits_coeff` ($\beta_m$) | 0.9 | Early missed visits (Visits 1–3) strongly signal disengagement. |
| `visit_compliance_pct_coeff` ($\beta_c$) | -0.024 | Higher protocol task compliance reduces dropout probability. |
| `ae_max_severity_coeff` ($\beta_s$) | 0.5 | More severe adverse events raise patient discontinuation risk. |
| `ae_count_coeff` ($\beta_a$) | 0.15 | Repeated early adverse events add cumulative treatment burden. |
| `age_u_shape_coeff` ($\beta_u$) | 0.35 | U-shaped age effect centered at 48 years; younger and older subjects have modestly elevated dropout risk. |
| `hidden_engagement_coeff` ($\beta_e$) | -0.65 | Unobserved intrinsic participant motivation (influences missed visits, compliance, and dropout so classes are non-separable). |
| `gaussian_noise_std` | 0.5 | Latent behavioral variance. |
| `random_label_flip_rate` | 0.05 | 5% random label noise reflecting unpredictable real-world relocations/events. |
| `prakriti_coeff` / `dosha_coeff` | 0.0 / 0.0 | **Negative controls**: intentionally zero causal effect on dropout. |

## 6. Negative-Control Verification (`prakriti` & `dosha`)

**Statement**: `prakriti` and `dosha` have **no built-in effect** (`coeff = 0.0`) on `dropped_out` in `generate_dataset.py`. Any minor variation across categories is purely sampling variance:

### Observed Dropout Rate by `prakriti`
| prakriti | Count | Observed Dropout Rate |
| --- | ---: | ---: |
| Kapha | 282 | 21.28% |
| Pitta | 274 | 21.53% |
| Pitta-Kapha | 346 | 26.88% |
| Sama | 171 | 27.49% |
| Vata | 287 | 27.18% |
| Vata-Kapha | 295 | 27.12% |
| Vata-Pitta | 345 | 23.77% |

### Observed Dropout Rate by `dosha`
| dosha | Count | Observed Dropout Rate |
| --- | ---: | ---: |
| Kapha | 688 | 23.98% |
| Pitta | 661 | 25.42% |
| Vata | 651 | 25.50% |
