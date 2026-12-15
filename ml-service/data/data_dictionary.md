# NexTrial Synthetic Dropout Dataset — Data Dictionary (`v1`)

> **Observation Point (Cutoff)**: Strictly **Visit 3 of 8** (approx. Day 28).  
> **Leakage Policy**: No feature may include visits 4–8, post-Visit-3 adverse events, or final participant status.

| Column | Type | Range / Allowed Values | Computation Rule (Backend & ML Parity) |
| --- | --- | --- | --- |
| `participant_id` | `string` | `SYN-0001` .. `SYN-2000` (or Subject ID pseudonym) | Pseudonymous identifier only. Never passed as a model feature. |
| `age` | `float` | `[18.0, 80.0]` (integer or 1 decimal) | Participant age in years at screening (`participant.age`). |
| `gender` | `string (enum)` | `"M"`, `"F"`, `"Other"` | Mapped from `participant.sex`: `"Male" -> "M"`, `"Female" -> "F"`, `"Other" -> "Other"`. |
| `distance_km` | `float` | `[0.5, 250.0]` | Travel distance from residence to site in km (`participant.distanceKm`, clipped to `[0.5, 250.0]`). |
| `prakriti` | `string (enum)` | `"Vata"`, `"Pitta"`, `"Kapha"`, `"Vata-Pitta"`, `"Pitta-Kapha"`, `"Vata-Kapha"`, `"Sama"` | Mapped from `participant.ayurveda.prakriti` in Title-Case. **Negative-control feature.** |
| `dosha` | `string (enum)` | `"Vata"`, `"Pitta"`, `"Kapha"` | Predominant baseline dosha imbalance derived from `participant.ayurveda.doshaImbalance[0]` (e.g., `"Vata Vriddhi" -> "Vata"`, fallback via dominant `prakriti` dosha or `"Vata"`). **Negative-control feature.** |
| `missed_visits` | `int` | `{0, 1, 2, 3}` | Count of `Visit` records with `visitNo <= 3` and `status === "Missed"`. |
| `visit_compliance_pct` | `float` | `[0.0, 100.0]` | Percentage of scheduled tasks/visits in Visits 1–3 completed on schedule: `100 * ((3 - missed_visits) / 3) * task_completion_rate` (in backend: `(in_window_completed_visits_1_to_3 * 1.0 + out_of_window_completed_visits_1_to_3 * 0.7) / 3 * 100`, capped at `100 * ((3 - missed_visits) / 3)`). |
| `ae_count` | `int` | `>= 0` | Count of `AdverseEvent` records for the participant with `onsetDate <= visit3CutoffDate`. |
| `ae_max_severity` | `int` | `{0, 1, 2, 3}` | Max severity among AEs up to Visit 3 (`0` = None iff `ae_count == 0`, `1` = Mild, `2` = Moderate, `3` = Severe). |
| `dropped_out` | `int` (target) | `{0, 1}` | `1` if participant withdrew or was lost to follow-up before completing Visit 8; `0` otherwise. Not used during inference. |
