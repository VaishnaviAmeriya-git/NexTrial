const models = require('../models');
const { Participant, RiskPrediction, Alert } = models;
const MLClient = require('./mlClient');
const { extractForParticipant } = require('./featureExtractor');
const { recordAudit } = require('../middleware/audit');

/**
 * Normalizes ML service response factors to match both frontend camelCase and snake_case.
 */
function normalizePredictionPayload(predData, features) {
  const rawFactors = predData.top_factors || predData.topFactors || [];
  const topFactors = rawFactors.map((f) => ({
    feature: f.feature,
    label: f.label || f.feature,
    value: f.value,
    contribution: Number(f.contribution ?? 0),
    direction: f.direction || 'Increases risk',
  }));

  return {
    probability: predData.probability,
    band: predData.band,
    topFactors,
    top_factors: topFactors,
    suggestedActions: predData.suggested_actions || predData.suggestedActions || [],
    modelVersion: predData.model_version || predData.modelVersion || 'v1.0-rf',
    model_version: predData.model_version || predData.modelVersion || 'v1.0-rf',
    explanationMethod: predData.explanation_method || 'shap_tree_explainer',
    featuresSnapshot: features,
    synthetic_data: true,
    predictionAvailable: true,
    status: 'available',
  };
}

/**
 * Computes dropout risk for a single participant, persists RiskPrediction,
 * triggers deduplicated High-risk alert, and writes an AuditLog entry.
 *
 * Returns { visit3RequiredError: true } if Visit 3 is not completed (unless skipVisit3Check is true).
 */
async function evaluateAndStoreParticipantRisk({
  participant,
  user,
  req = null,
  enforceVisit3Completed = true,
}) {
  const { features, visit3Completed } = await extractForParticipant(participant, models);

  if (enforceVisit3Completed && !visit3Completed) {
    return {
      visit3NotCompleted: true,
      available: false,
      status: 'visit3_incomplete',
    };
  }

  const mlRes = await MLClient.predictRisk(features);
  if (!mlRes.available || !mlRes.data) {
    return {
      visit3NotCompleted: false,
      available: false,
      status: 'unavailable',
      data: {
        status: 'unavailable',
        predictionAvailable: false,
        message: 'Prediction unavailable',
        participantId: participant.subjectId,
        probability: null,
        band: 'Unavailable',
        topFactors: [],
        top_factors: [],
        suggestedActions: [
          'Prediction unavailable. Proceed with standard clinical monitoring.',
        ],
        modelVersion: 'unavailable',
        synthetic_data: true,
      },
    };
  }

  const normalized = normalizePredictionPayload(mlRes.data, features);

  const record = await RiskPrediction.create({
    participantId: participant._id,
    trialId: participant.trialId,
    asOfVisitNo: 3,
    probability: normalized.probability,
    band: normalized.band,
    riskLevel: normalized.band,
    topFactors: normalized.topFactors,
    featuresSnapshot: features,
    suggestedActions: normalized.suggestedActions,
    modelVersion: normalized.modelVersion,
    explanationMethod: normalized.explanationMethod,
    createdBy: user?._id || null,
    computedAt: new Date(),
  });

  // Deduplicated dashboard alert when participant enters High risk band
  if (normalized.band === 'High') {
    const existingAlert = await Alert.findOne({
      type: 'HIGH_DROPOUT_RISK',
      participantId: participant._id,
      status: 'open',
    });
    if (!existingAlert) {
      await Alert.create({
        type: 'HIGH_DROPOUT_RISK',
        trialId: participant.trialId,
        participantId: participant._id,
        severity: 'warning',
        message: `Participant ${participant.subjectId} flagged HIGH dropout risk (${Math.round(normalized.probability * 100)}%) as of Visit 3. Coordinator outreach recommended.`,
        status: 'open',
      });
    }
  }

  // Write audit log for every prediction
  if (user) {
    await recordAudit({
      who: user._id,
      userEmail: user.email,
      userRole: user.role,
      entity: 'RiskPrediction',
      entityId: record._id,
      action: 'PREDICT_RISK',
      before: null,
      after: {
        participantId: participant._id,
        subjectId: participant.subjectId,
        asOfVisitNo: 3,
        probability: normalized.probability,
        band: normalized.band,
        modelVersion: normalized.modelVersion,
        featuresSnapshot: features,
      },
      req: req || { ip: '127.0.0.1', headers: { 'user-agent': 'NexTrial-Async-Hook' } },
    });
  }

  return {
    visit3NotCompleted: false,
    available: true,
    status: 'available',
    record,
    data: {
      ...normalized,
      _id: record._id,
      participantId: participant.subjectId,
      computedAt: record.computedAt,
      createdAt: record.createdAt,
    },
  };
}

/**
 * Non-blocking async trigger called when Visit 3 is marked Completed.
 * Never throws or delays HTTP response.
 */
function triggerRiskPredictionAsync(participantId, user, req = null) {
  setImmediate(async () => {
    try {
      const mongoose = require('mongoose');
      if (mongoose.connection.readyState !== 1) return;
      const participant = await Participant.findById(participantId);
      if (!participant || mongoose.connection.readyState !== 1) return;
      await evaluateAndStoreParticipantRisk({
        participant,
        user,
        req,
        enforceVisit3Completed: true,
      });
    } catch (err) {
      console.warn(`[RiskAsyncTrigger] Non-blocking prediction error: ${err.message}`);
    }
  });
}

module.exports = {
  normalizePredictionPayload,
  evaluateAndStoreParticipantRisk,
  triggerRiskPredictionAsync,
};
