const express = require('express');
const { z } = require('zod');
const { Trial, Participant, AdverseEvent, Visit, DataQuery, EthicsApproval, RiskPrediction, Alert } = require('../models');
const { authenticate } = require('../middleware/auth');
const { requireTrialAccess, authorize } = require('../middleware/rbac');
const { recordAudit } = require('../middleware/audit');
const { calculateTrialHealthScore } = require('../services/healthScoreService');

const router = express.Router();

router.use(authenticate);

const trialSchema = z.object({
  title: z.string().min(3),
  shortCode: z.string().min(2).max(12),
  phase: z.enum(['Phase I', 'Phase II', 'Phase III', 'Phase IV', 'Pilot / Exploratory']),
  condition: z.string().min(2),
  formulation: z.string().min(2),
  design: z.enum([
    'Randomized, Double-Blind, Placebo-Controlled',
    'Open-Label, Active-Controlled',
    'Single-Arm Exploratory',
    'Cross-Over Comparative',
  ]),
  targetEnrollment: z.number().int().positive(),
  protocolVersion: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  expectedEnrollmentDate: z.string().optional(),
  visitSchedule: z.array(
    z.object({
      visitNo: z.number().int(),
      name: z.string(),
      dayOffset: z.number(),
      windowDays: z.number(),
    })
  ).optional(),
});

// GET /trials (filtered by user trial access)
router.get('/', async (req, res, next) => {
  try {
    let query = {};
    if (req.user.role !== 'admin') {
      query._id = { $in: req.user.assignedTrials || [] };
    }
    if (req.query.status) {
      query.status = req.query.status;
    }

    const trials = await Trial.find(query).sort({ createdAt: -1 });
    res.status(200).json({ success: true, data: trials });
  } catch (err) {
    next(err);
  }
});

// POST /trials (Admin, PI, Coordinator)
router.post('/', authorize(['admin', 'pi', 'coordinator']), async (req, res, next) => {
  try {
    const parse = trialSchema.safeParse(req.body);
    if (!parse.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid trial input', details: parse.error.issues },
      });
    }

    const data = parse.data;
    // Default 8-visit schedule if none provided
    if (!data.visitSchedule || data.visitSchedule.length === 0) {
      data.visitSchedule = [
        { visitNo: 1, name: 'Screening & Baseline', dayOffset: 0, windowDays: 2 },
        { visitNo: 2, name: 'Randomization & Initiation', dayOffset: 14, windowDays: 3 },
        { visitNo: 3, name: 'Follow-up & Risk Check', dayOffset: 28, windowDays: 3 },
        { visitNo: 4, name: 'Mid-term Assessment', dayOffset: 42, windowDays: 4 },
        { visitNo: 5, name: 'Routine Follow-up', dayOffset: 56, windowDays: 4 },
        { visitNo: 6, name: 'Clinical Evaluation', dayOffset: 70, windowDays: 4 },
        { visitNo: 7, name: 'Pre-completion Review', dayOffset: 84, windowDays: 4 },
        { visitNo: 8, name: 'Final Study Exit', dayOffset: 90, windowDays: 5 },
      ];
    }

    data.createdBy = req.user._id;
    const trial = await Trial.create(data);

    // If pi or coordinator created, assign trial to them automatically
    if (['pi', 'coordinator'].includes(req.user.role)) {
      req.user.assignedTrials.push(trial._id);
      await req.user.save();
    }

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'Trial',
      entityId: trial._id,
      action: 'CREATE',
      before: null,
      after: trial,
      req,
    });

    res.status(201).json({ success: true, data: trial });
  } catch (err) {
    next(err);
  }
});

// GET /trials/analytics/dashboard - Real database analytics for Dashboard
router.get('/analytics/dashboard', async (req, res, next) => {
  try {
    const trialQuery = req.user.role !== 'admin' ? { _id: { $in: req.user.assignedTrials || [] } } : {};
    const trials = await Trial.find(trialQuery).sort({ createdAt: -1 });
    const trialIds = trials.map((t) => t._id);

    const requestedTrialId = req.query.trialId;
    const focusTrial =
      (requestedTrialId && trials.find((t) => t._id.toString() === requestedTrialId)) ||
      trials[0] ||
      null;

    const [
      totalParticipants,
      enrolledParticipants,
      totalVisits,
      visitsCompleted,
      openAlertsCount,
      predictions,
      participantsForTrends,
    ] = await Promise.all([
      Participant.countDocuments({ trialId: { $in: trialIds } }),
      Participant.countDocuments({
        trialId: { $in: trialIds },
        status: { $in: ['Enrolled', 'Active', 'Completed', 'Withdrawn', 'Lost to follow-up'] },
      }),
      Visit.countDocuments({ trialId: { $in: trialIds } }),
      Visit.countDocuments({ trialId: { $in: trialIds }, status: 'Completed' }),
      Alert.countDocuments({ trialId: { $in: trialIds }, status: 'open' }),
      req.user.role === 'recruiter'
        ? Promise.resolve([])
        : RiskPrediction.find({ trialId: { $in: trialIds } }).sort({ createdAt: -1 }),
      Participant.find({ trialId: { $in: trialIds }, enrolledAt: { $ne: null } })
        .select('enrolledAt createdAt')
        .sort({ enrolledAt: 1 }),
    ]);

    // Deduplicate latest prediction per participant
    const latestRiskByParticipant = new Map();
    for (const p of predictions) {
      const pid = p.participantId.toString();
      if (!latestRiskByParticipant.has(pid)) {
        latestRiskByParticipant.set(pid, p);
      }
    }

    const bandCounts = { Low: 0, Medium: 0, High: 0 };
    for (const r of latestRiskByParticipant.values()) {
      if (bandCounts[r.band] !== undefined) bandCounts[r.band]++;
    }

    // Build real monthly cumulative enrollment trend from Participant.enrolledAt
    const totalTarget = trials.reduce((acc, t) => acc + (t.targetEnrollment || 0), 0);
    const monthBuckets = new Map();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    for (const p of participantsForTrends) {
      const d = new Date(p.enrolledAt || p.createdAt);
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const label = `${monthNames[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
      if (!monthBuckets.has(key)) {
        monthBuckets.set(key, { key, month: label, count: 0 });
      }
      monthBuckets.get(key).count++;
    }

    const sortedBuckets = Array.from(monthBuckets.values()).sort((a, b) => a.key.localeCompare(b.key));
    let cumulative = 0;
    const nBuckets = Math.max(1, sortedBuckets.length);
    const participantTrends = sortedBuckets.map((b, idx) => {
      cumulative += b.count;
      return {
        month: b.month,
        actual: cumulative,
        target: Math.round((totalTarget * (idx + 1)) / nBuckets),
      };
    });

    const focusHealthScore = focusTrial ? await calculateTrialHealthScore(focusTrial) : null;

    res.status(200).json({
      success: true,
      data: {
        trialProgress: {
          totalTrials: trials.length,
          activeTrials: trials.filter((t) => t.status === 'Active').length,
          iecPendingTrials: trials.filter((t) => t.status === 'IEC Pending').length,
          ctriRegisteredTrials: trials.filter((t) => t.status === 'CTRI Registered').length,
          totalParticipants,
          enrolledParticipants,
          targetEnrollment: totalTarget,
          visitsCompleted,
          totalVisits,
          highRiskCount: bandCounts.High,
          openAlertsCount,
        },
        participantTrends,
        dropoutRiskDistribution: [
          { name: 'Low Risk', band: 'Low', count: bandCounts.Low, color: '#1E7B45' },
          { name: 'Medium Risk', band: 'Medium', count: bandCounts.Medium, color: '#B26A00' },
          { name: 'High Risk', band: 'High', count: bandCounts.High, color: '#B3261E' },
        ],
        focusTrialId: focusTrial?._id || null,
        focusHealthScore,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /trials/:id
router.get('/:id', requireTrialAccess, async (req, res, next) => {
  try {
    const trial = await Trial.findById(req.params.id);
    if (!trial) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Trial not found' },
      });
    }
    res.status(200).json({ success: true, data: trial });
  } catch (err) {
    next(err);
  }
});

// PATCH /trials/:id
router.patch('/:id', requireTrialAccess, authorize(['admin', 'pi', 'coordinator', 'investigator']), async (req, res, next) => {
  try {
    const trial = await Trial.findById(req.params.id);
    if (!trial) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Trial not found' } });
    }

    const before = trial.toObject();
    const allowed = ['title', 'status', 'phase', 'condition', 'formulation', 'design', 'targetEnrollment', 'protocolVersion', 'startDate', 'endDate', 'expectedEnrollmentDate', 'ctri'];
    
    allowed.forEach(f => {
      if (req.body[f] !== undefined) {
        trial[f] = req.body[f];
      }
    });

    await trial.save();

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'Trial',
      entityId: trial._id,
      action: req.body.status && req.body.status !== before.status ? 'STATUS_CHANGE' : 'UPDATE',
      before,
      after: trial.toObject(),
      req,
    });

    res.status(200).json({ success: true, data: trial });
  } catch (err) {
    next(err);
  }
});

// GET /trials/:id/health-score
router.get('/:id/health-score', requireTrialAccess, async (req, res, next) => {
  try {
    const trial = await Trial.findById(req.params.id);
    if (!trial) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Trial not found' } });
    }

    const health = await calculateTrialHealthScore(trial);
    res.status(200).json({ success: true, data: health });
  } catch (err) {
    next(err);
  }
});

// GET /trials/:id/summary
router.get('/:id/summary', requireTrialAccess, async (req, res, next) => {
  try {
    const trial = await Trial.findById(req.params.id);
    if (!trial) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Trial not found' } });
    }

    const trialId = trial._id;
    const [enrolled, completed, active, withdrawn, saeCount, openQueries, ethics] = await Promise.all([
      Participant.countDocuments({ trialId }),
      Participant.countDocuments({ trialId, status: 'Completed' }),
      Participant.countDocuments({ trialId, status: 'Active' }),
      Participant.countDocuments({ trialId, status: { $in: ['Withdrawn', 'Lost to follow-up'] } }),
      AdverseEvent.countDocuments({ trialId, serious: true }),
      DataQuery.countDocuments({ trialId, status: 'Open' }),
      EthicsApproval.findOne({ trialId, status: 'Active' }).sort({ validUntil: -1 }),
    ]);

    const health = await calculateTrialHealthScore(trial);

    res.status(200).json({
      success: true,
      data: {
        trial,
        enrolled,
        completed,
        active,
        withdrawn,
        targetEnrollment: trial.targetEnrollment,
        enrollmentPct: Math.min(100, Math.round((enrolled / trial.targetEnrollment) * 100)),
        saeCount,
        openQueries,
        activeEthicsApproval: ethics,
        healthScore: health,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /trials/:id/kpis
router.get('/:id/kpis', requireTrialAccess, async (req, res, next) => {
  try {
    const trial = await Trial.findById(req.params.id);
    if (!trial) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Trial not found' } });
    }

    const trialId = trial._id;
    const [totalParticipants, totalVisits, missedVisits, totalAEs, seriousAEs] = await Promise.all([
      Participant.countDocuments({ trialId }),
      Visit.countDocuments({ trialId }),
      Visit.countDocuments({ trialId, status: 'Missed' }),
      AdverseEvent.countDocuments({ trialId }),
      AdverseEvent.countDocuments({ trialId, serious: true }),
    ]);

    const visitCompliancePct = totalVisits > 0 ? Math.round(((totalVisits - missedVisits) / totalVisits) * 100) : 100;

    res.status(200).json({
      success: true,
      data: {
        totalParticipants,
        totalVisits,
        missedVisits,
        visitCompliancePct,
        totalAEs,
        seriousAEs,
      },
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
