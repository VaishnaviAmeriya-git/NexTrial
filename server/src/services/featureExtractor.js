/**
 * Feature Extractor Service (NexTrial Backend -> ML Service Parity)
 *
 * Strictly extracts features available up to Visit 3 of 8 (no post-Visit-3 leakage).
 * Exact rules match ml-service/data/data_dictionary.md and tests/fixtures/feature_parity.json.
 */

const PRAKRITI_TITLE_MAP = {
  vata: 'Vata',
  pitta: 'Pitta',
  kapha: 'Kapha',
  'vata-pitta': 'Vata-Pitta',
  'pitta-kapha': 'Pitta-Kapha',
  'vata-kapha': 'Vata-Kapha',
  sama: 'Sama',
};

const PRAKRITI_DOMINANT_DOSHA = {
  Vata: 'Vata',
  Pitta: 'Pitta',
  Kapha: 'Kapha',
  'Vata-Pitta': 'Vata',
  'Pitta-Kapha': 'Pitta',
  'Vata-Kapha': 'Vata',
  Sama: 'Vata',
};

const SEVERITY_MAP = {
  Mild: 1,
  Moderate: 2,
  Severe: 3,
};

function mapGender(sex) {
  if (sex === 'Male' || sex === 'M') return 'M';
  if (sex === 'Female' || sex === 'F') return 'F';
  return 'Other';
}

function mapPrakriti(raw) {
  if (!raw) return 'Sama';
  const key = String(raw).trim().toLowerCase();
  return PRAKRITI_TITLE_MAP[key] || 'Sama';
}

function mapDosha(doshaImbalance, prakritiTitle) {
  const list = Array.isArray(doshaImbalance) ? doshaImbalance : [];
  for (const item of list) {
    const s = String(item).trim();
    if (s.startsWith('Vata')) return 'Vata';
    if (s.startsWith('Pitta')) return 'Pitta';
    if (s.startsWith('Kapha')) return 'Kapha';
  }
  return PRAKRITI_DOMINANT_DOSHA[prakritiTitle] || 'Vata';
}

/**
 * Pure feature builder operating on plain participant, visits, and adverseEvents arrays.
 * Used both in live routes and in the golden-file parity test suite.
 */
function buildFeaturesFromRecords(participant, visits = [], adverseEvents = []) {
  const earlyVisits = (visits || []).filter((v) => Number(v.visitNo) <= 3);

  const visit3 = earlyVisits.find((v) => Number(v.visitNo) === 3) || null;
  const visit3Completed = Boolean(visit3 && visit3.status === 'Completed');

  const missedVisits = earlyVisits.filter((v) => v.status === 'Missed').length;
  const inWindowCompleted = earlyVisits.filter((v) => v.status === 'Completed').length;
  const outOfWindowCompleted = earlyVisits.filter((v) => v.status === 'Out-of-window').length;

  // Deterministic compliance % bounded by 100 * ((3 - missed_visits) / 3), floored to 1 decimal
  const attendedScore = inWindowCompleted * 1.0 + outOfWindowCompleted * 0.7;
  const rawPct = (attendedScore / 3.0) * 100.0;
  const maxAllowed = 100.0 * ((3.0 - missedVisits) / 3.0);
  const visitCompliancePct = Math.min(
    Math.floor(rawPct * 10) / 10,
    Math.floor(maxAllowed * 1000) / 1000
  );

  // Visit 3 cutoff date for AE filtering (no post-Visit-3 leakage)
  const fallbackVisit = earlyVisits[earlyVisits.length - 1] || null;
  const cutoffRaw =
    visit3?.actualDate ||
    visit3?.windowEnd ||
    visit3?.scheduledDate ||
    fallbackVisit?.windowEnd ||
    fallbackVisit?.scheduledDate ||
    new Date();
  const cutoffDate = new Date(cutoffRaw);

  const earlyAEs = (adverseEvents || []).filter((ae) => {
    if (!ae.onsetDate) return false;
    return new Date(ae.onsetDate).getTime() <= cutoffDate.getTime();
  });

  const aeCount = earlyAEs.length;
  let aeMaxSeverity = 0;
  for (const ae of earlyAEs) {
    const sev = SEVERITY_MAP[ae.severity] || 1;
    if (sev > aeMaxSeverity) aeMaxSeverity = sev;
  }

  const rawAge = Number(participant.age ?? 48);
  const clippedAge = Math.max(18, Math.min(80, rawAge));
  const rawDist = Number(participant.distanceKm ?? 12);
  const clippedDist = Number(Math.max(0.5, Math.min(250.0, rawDist)).toFixed(1));
  const prakritiTitle = mapPrakriti(participant.ayurveda?.prakriti);
  const dosha = mapDosha(participant.ayurveda?.doshaImbalance, prakritiTitle);

  return {
    features: {
      participant_id: participant.subjectId,
      age: clippedAge,
      gender: mapGender(participant.sex),
      distance_km: clippedDist,
      prakriti: prakritiTitle,
      dosha,
      missed_visits: missedVisits,
      visit_compliance_pct: Number(Math.max(0, Math.min(100, visitCompliancePct)).toFixed(1)),
      ae_count: aeCount,
      ae_max_severity: aeCount === 0 ? 0 : aeMaxSeverity,
    },
    visit3Completed,
    cutoffDate,
  };
}

/**
 * Convenience DB loader for Express routes & async hooks.
 */
async function extractForParticipant(participant, models) {
  const { Visit, AdverseEvent } = models;
  const [visits, adverseEvents] = await Promise.all([
    Visit.find({ participantId: participant._id, visitNo: { $lte: 3 } }).sort({ visitNo: 1 }),
    AdverseEvent.find({ participantId: participant._id }),
  ]);
  return buildFeaturesFromRecords(participant, visits, adverseEvents);
}

module.exports = {
  buildFeaturesFromRecords,
  extractForParticipant,
  mapGender,
  mapPrakriti,
  mapDosha,
};
