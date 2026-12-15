const express = require('express');
const { Participant, RiskPrediction, Trial } = require('../models');
const { authenticate } = require('../middleware/auth');
const { requireTrialAccess, authorize } = require('../middleware/rbac');
const { recordAudit } = require('../middleware/audit');
const MLClient = require('../services/mlClient');
const { evaluateAndStoreParticipantRisk } = require('../services/riskPredictionService');

const router = express.Router();

router.use(authenticate);

function userCanAccessParticipantTrial(user, trialId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const assigned = (user.assignedTrials || []).map((t) => t.toString());
  return assigned.includes(trialId.toString());
}

// POST /api/v1/participants/:id/risk (pi, coordinator, investigator + admin)
router.post(
  '/participants/:id/risk',
  authorize(['admin', 'pi', 'coordinator', 'investigator']),
  async (req, res, next) => {
    try {
      const participant = await Participant.findById(req.params.id);
      if (!participant) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Participant not found' },
        });
      }

      if (!userCanAccessParticipantTrial(req.user, participant.trialId)) {
        return res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not have access to this participant trial' },
        });
      }

      const result = await evaluateAndStoreParticipantRisk({
        participant,
        user: req.user,
        req,
        enforceVisit3Completed: true,
      });

      if (result.visit3NotCompleted) {
        return res.status(409).json({
          error: {
            code: 'VISIT_3_NOT_COMPLETED',
            message:
              'Cannot compute dropout risk before Visit 3 of 8 is marked Completed. Please complete Visits 1-3 first.',
          },
        });
      }

      // If ML service is down or >3s timeout, never 500 — return status: 'unavailable'
      return res.status(200).json({
        success: true,
        status: result.status,
        data: result.data,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/participants/:id/risk (latest result + history)
router.get(
  '/participants/:id/risk',
  authorize(['admin', 'pi', 'coordinator', 'investigator']),
  async (req, res, next) => {
    try {
      const participant = await Participant.findById(req.params.id);
      if (!participant) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Participant not found' },
        });
      }

      if (!userCanAccessParticipantTrial(req.user, participant.trialId)) {
        return res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not have access to this participant trial' },
        });
      }

      const history = await RiskPrediction.find({ participantId: participant._id })
        .sort({ createdAt: -1 })
        .limit(50);

      res.status(200).json({
        success: true,
        data: {
          participantId: participant._id,
          subjectId: participant.subjectId,
          latest: history[0] || null,
          history,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/trials/:id/risk/refresh (pi, coordinator + admin; forbidden for investigator & recruiter)
router.post(
  '/trials/:id/risk/refresh',
  requireTrialAccess,
  authorize(['admin', 'pi', 'coordinator']),
  async (req, res, next) => {
    try {
      const trialId = req.params.id;
      const trial = await Trial.findById(trialId);
      if (!trial) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Trial not found' } });
      }

      const participants = await Participant.find({
        trialId,
        status: { $in: ['Enrolled', 'Active', 'Completed', 'Withdrawn', 'Lost to follow-up'] },
      });

      let updatedCount = 0;
      let skippedVisit3Incomplete = 0;
      let mlUnavailable = false;

      for (const p of participants) {
        const result = await evaluateAndStoreParticipantRisk({
          participant: p,
          user: req.user,
          req,
          enforceVisit3Completed: true,
        });
        if (result.visit3NotCompleted) {
          skippedVisit3Incomplete++;
        } else if (!result.available) {
          mlUnavailable = true;
          break;
        } else {
          updatedCount++;
        }
      }

      if (mlUnavailable && updatedCount === 0) {
        return res.status(200).json({
          success: true,
          status: 'unavailable',
          message: 'Prediction unavailable',
          count: 0,
        });
      }

      res.status(200).json({
        success: true,
        status: 'available',
        message: `Batch risk evaluation completed for ${updatedCount} eligible participants (${skippedVisit3Incomplete} awaiting Visit 3).`,
        count: updatedCount,
        skippedVisit3Incomplete,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/trials/:id/risk-summary (counts per band for admin; counts + high-risk worklist for pi & coordinator)
router.get(
  '/trials/:id/risk-summary',
  requireTrialAccess,
  authorize(['admin', 'pi', 'coordinator', 'investigator']),
  async (req, res, next) => {
    try {
      const trialId = req.params.id;
      const trial = await Trial.findById(trialId);
      if (!trial) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Trial not found' } });
      }

      // Fetch latest prediction per participant in trial
      const predictions = await RiskPrediction.find({ trialId })
        .sort({ createdAt: -1 })
        .populate('participantId', 'subjectId age sex distanceKm status ayurveda');

      const latestByParticipant = new Map();
      for (const pred of predictions) {
        if (!pred.participantId) continue;
        const pid = pred.participantId._id.toString();
        if (!latestByParticipant.has(pid)) {
          latestByParticipant.set(pid, pred);
        }
      }

      const counts = { Low: 0, Medium: 0, High: 0, totalEvaluated: 0 };
      const highRiskWorklist = [];

      for (const pred of latestByParticipant.values()) {
        counts.totalEvaluated++;
        if (counts[pred.band] !== undefined) counts[pred.band]++;
        if (pred.band === 'High') {
          highRiskWorklist.push({
            participantId: pred.participantId._id,
            subjectId: pred.participantId.subjectId,
            age: pred.participantId.age,
            sex: pred.participantId.sex,
            distanceKm: pred.participantId.distanceKm,
            prakriti: pred.participantId.ayurveda?.prakriti,
            probability: pred.probability,
            band: pred.band,
            topFactors: pred.topFactors,
            suggestedActions: pred.suggestedActions,
            computedAt: pred.computedAt || pred.createdAt,
          });
        }
      }

      highRiskWorklist.sort((a, b) => b.probability - a.probability);

      const responseData = {
        trialId,
        trialShortCode: trial.shortCode,
        counts,
      };

      // Admin sees aggregate counts per band; PI and Coordinator (and Investigator) get high-risk worklist too
      if (['pi', 'coordinator', 'investigator'].includes(req.user.role)) {
        responseData.highRiskWorklist = highRiskWorklist;
      }

      res.status(200).json({
        success: true,
        data: responseData,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/ml/model-info (admin, pi)
router.get('/ml/model-info', authorize(['admin', 'pi']), async (req, res, next) => {
  try {
    const info = await MLClient.getModelInfo();
    res.status(200).json({
      success: true,
      status: info.status,
      data: info.data,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/ml/retrain (Admin only - retained cleanly)
router.post('/ml/retrain', authorize(['admin']), async (req, res, next) => {
  try {
    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'MLModel',
      entityId: 'v1.0-rf',
      action: 'RETRAIN',
      before: null,
      after: { triggeredAt: new Date(), note: 'Offline CLI retraining via ml-service/src/train.py' },
      req,
    });

    res.status(202).json({
      success: true,
      data: {
        status: 'accepted',
        message: 'Retraining logged. Run `python -m src.train` in ml-service for reproducible training.',
      },
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
