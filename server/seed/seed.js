const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const models = require('../src/models');
const {
  User,
  Trial,
  EthicsApproval,
  Participant,
  Consent,
  Visit,
  AdverseEvent,
  ProtocolDeviation,
  DataQuery,
  RiskPrediction,
  Alert,
  AuditLog,
  Settings,
} = models;
const { connectDB, disconnectDB } = require('../src/config/db');
const AlertsService = require('../src/services/alertsService');
const MLClient = require('../src/services/mlClient');
const { buildFeaturesFromRecords } = require('../src/services/featureExtractor');
const { normalizePredictionPayload } = require('../src/services/riskPredictionService');
const { GENESIS_HASH, computeAuditHash } = require('../src/utils/auditVerifier');

function parseDemoCohortCsv(csvPath) {
  const raw = fs.readFileSync(csvPath, 'utf-8').trim();
  const lines = raw.split(/\r?\n/);
  const headers = lines[0].split(',').map((h) => h.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = lines[i].split(',').map((c) => c.trim());
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx];
    });
    rows.push({
      participant_id: obj.participant_id,
      age: Number(obj.age),
      gender: obj.gender,
      distance_km: Number(obj.distance_km),
      prakriti: obj.prakriti,
      dosha: obj.dosha,
      missed_visits: parseInt(obj.missed_visits, 10),
      visit_compliance_pct: Number(obj.visit_compliance_pct),
      ae_count: parseInt(obj.ae_count, 10),
      ae_max_severity: parseInt(obj.ae_max_severity, 10),
      dropped_out: parseInt(obj.dropped_out, 10),
    });
  }
  return rows;
}

function genderToSex(g) {
  if (g === 'M') return 'Male';
  if (g === 'F') return 'Female';
  return 'Other';
}

function severityCodeToLabel(code) {
  if (code === 3) return 'Severe';
  if (code === 2) return 'Moderate';
  return 'Mild';
}

async function seed(options = {}) {
  const ifEmpty = options.ifEmpty || process.argv.includes('--if-empty');
  console.log(`[Seed] Starting database seed from demo_cohort_v1.csv${ifEmpty ? ' (--if-empty mode)' : ''}...`);
  await connectDB();

  if (ifEmpty) {
    const [userCount, trialCount] = await Promise.all([
      User.countDocuments({}),
      Trial.countDocuments({}),
    ]);
    if (userCount > 0 && trialCount > 0) {
      console.log(`[Seed] Database already has ${userCount} users and ${trialCount} trials. Preserving existing data.`);
      await disconnectDB();
      process.exit(0);
    }
    console.log('[Seed] Database is empty. Proceeding with initial demo seed...');
  }

  await Promise.all([
    User.deleteMany({}),
    Trial.deleteMany({}),
    EthicsApproval.deleteMany({}),
    Participant.deleteMany({}),
    Consent.deleteMany({}),
    Visit.deleteMany({}),
    AdverseEvent.deleteMany({}),
    ProtocolDeviation.deleteMany({}),
    DataQuery.deleteMany({}),
    RiskPrediction.deleteMany({}),
    Alert.deleteMany({}),
    AuditLog.deleteMany({}),
    Settings.deleteMany({}),
  ]);
  console.log('[Seed] Cleared collections.');

  // --- 1. Global Settings ---
  const settings = await Settings.create({
    key: 'global_ctms_settings',
    regulatoryTimelines: {
      saeInitialReportDueHours: 24,
      saeDetailedReportDueDays: 14,
      iecExpiryWarningDays: 30,
      queryOverdueDays: 14,
    },
    trialHealthScoreWeights: {
      enrollment: 0.25,
      retention: 0.25,
      compliance: 0.20,
      safety: 0.15,
      quality: 0.15,
    },
    riskBands: {
      lowMax: 0.30,
      mediumMax: 0.60,
    },
  });

  // --- 2. Users (5 deck roles + 3 legacy roles, all explicitly approved) ---
  const now = new Date();
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@nextrial.org').toLowerCase();
  const adminName = process.env.ADMIN_NAME || 'Dr. Rajesh Sharma';
  const adminPlain = process.env.ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD || 'Admin@NexTrial2026!';

  const pAdmin = await bcrypt.hash(adminPlain, 12);
  const pPi = await bcrypt.hash(process.env.SEED_PI_PASSWORD || 'PrincipalInv@NexTrial2026!', 12);
  const pCoord = await bcrypt.hash(process.env.SEED_COORDINATOR_PASSWORD || 'Coordinator@NexTrial2026!', 12);
  const pInvest = await bcrypt.hash(process.env.SEED_INVESTIGATOR_PASSWORD || 'Investigator@NexTrial2026!', 12);
  const pRecruit = await bcrypt.hash(process.env.SEED_RECRUITER_PASSWORD || 'Recruiter@NexTrial2026!', 12);
  const pIec = await bcrypt.hash(process.env.SEED_IEC_PASSWORD || 'IECMember@NexTrial2026!', 12);
  const pPv = await bcrypt.hash(process.env.SEED_PV_PASSWORD || 'PVOfficer@NexTrial2026!', 12);
  const pDsmb = await bcrypt.hash(process.env.SEED_DSMB_PASSWORD || 'DSMBReviewer@NexTrial2026!', 12);

  const users = await User.create([
    { name: adminName, email: adminEmail, passwordHash: pAdmin, role: 'admin', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'Prof. Dr. Meera Kulkarni (PI)', email: 'pi@nextrial.org', passwordHash: pPi, role: 'pi', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'Pooja Verma (Coordinator)', email: 'coordinator@nextrial.org', passwordHash: pCoord, role: 'coordinator', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'Dr. Arvind Joshi (Investigator)', email: 'investigator@nextrial.org', passwordHash: pInvest, role: 'investigator', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'RohanPatel (Recruiter)', email: 'recruiter@nextrial.org', passwordHash: pRecruit, role: 'recruiter', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'Dr. Sunita Deshmukh (IEC)', email: 'iec@nextrial.org', passwordHash: pIec, role: 'iec_member', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'Dr. Vikram Malhotra (PV)', email: 'pvofficer@nextrial.org', passwordHash: pPv, role: 'pv_officer', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
    { name: 'Dr. Ananya Ray (DSMB)', email: 'dsmb@nextrial.org', passwordHash: pDsmb, role: 'dsmb', status: 'approved', isActive: true, approvedAt: now, mustChangePassword: false },
  ]);

  const adminUser = users[0];
  const piUser = users[1];
  const coordinatorUser = users[2];
  const investigatorUser = users[3];

  // --- 3. Seed 3 Trials ---
  const standardVisits = [
    { visitNo: 1, name: 'Screening & Baseline', dayOffset: 0, windowDays: 2 },
    { visitNo: 2, name: 'Randomization & Day 14 Check', dayOffset: 14, windowDays: 3 },
    { visitNo: 3, name: 'Day 28 Dropout Risk Assessment', dayOffset: 28, windowDays: 3 },
    { visitNo: 4, name: 'Mid-term Clinical Evaluation', dayOffset: 42, windowDays: 4 },
    { visitNo: 5, name: 'Day 56 Protocol Follow-up', dayOffset: 56, windowDays: 4 },
    { visitNo: 6, name: 'Day 70 Therapeutic Efficacy', dayOffset: 70, windowDays: 4 },
    { visitNo: 7, name: 'Pre-exit Assessment', dayOffset: 84, windowDays: 4 },
    { visitNo: 8, name: 'Final Study Exit & Endpoint', dayOffset: 90, windowDays: 5 },
  ];

  const trial1 = await Trial.create({
    title: 'Evaluation of Yogaraja Guggulu in Sandhivata (Knee Osteoarthritis)',
    shortCode: 'NT-KNEE-01',
    phase: 'Phase II',
    condition: 'Sandhivata (Knee Osteoarthritis)',
    formulation: 'Yogaraja Guggulu (500mg bid) with Janu Basti',
    design: 'Randomized, Double-Blind, Placebo-Controlled',
    targetEnrollment: 150,
    status: 'Active',
    protocolVersion: '2.1',
    startDate: new Date(Date.now() - 80 * 24 * 60 * 60 * 1000),
    endDate: new Date(Date.now() + 100 * 24 * 60 * 60 * 1000),
    expectedEnrollmentDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    ctri: { number: 'CTRI/2026/03/048123', registeredAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000), prospective: true },
    visitSchedule: standardVisits,
    createdBy: piUser._id,
    milestones: [
      { name: 'Protocol Finalization', dueDate: new Date(Date.now() - 120 * 24 * 60 * 60 * 1000), doneAt: new Date(Date.now() - 118 * 24 * 60 * 60 * 1000) },
      { name: 'IEC Approval Secured', dueDate: new Date(Date.now() - 95 * 24 * 60 * 60 * 1000), doneAt: new Date(Date.now() - 92 * 24 * 60 * 60 * 1000) },
      { name: 'First Participant In', dueDate: new Date(Date.now() - 75 * 24 * 60 * 60 * 1000), doneAt: new Date(Date.now() - 74 * 24 * 60 * 60 * 1000) },
    ],
  });

  const trial2 = await Trial.create({
    title: 'Efficacy of Nishamalaki Kwatha and Chandraprabha Vati in Madhumeha (Type 2 Diabetes)',
    shortCode: 'NT-DIAB-02',
    phase: 'Phase III',
    condition: 'Madhumeha (Type 2 Diabetes Mellitus)',
    formulation: 'Nishamalaki Kwatha & Chandraprabha Vati',
    design: 'Open-Label, Active-Controlled',
    targetEnrollment: 120,
    status: 'CTRI Registered',
    protocolVersion: '1.4',
    startDate: new Date(Date.now() - 65 * 24 * 60 * 60 * 1000),
    endDate: new Date(Date.now() + 115 * 24 * 60 * 60 * 1000),
    expectedEnrollmentDate: new Date(Date.now() + 45 * 24 * 60 * 60 * 1000),
    ctri: { number: 'CTRI/2026/01/045890', registeredAt: new Date(Date.now() - 80 * 24 * 60 * 60 * 1000), prospective: true },
    visitSchedule: standardVisits,
    createdBy: piUser._id,
    milestones: [
      { name: 'IEC Approval Secured', dueDate: new Date(Date.now() - 85 * 24 * 60 * 60 * 1000), doneAt: new Date(Date.now() - 82 * 24 * 60 * 60 * 1000) },
      { name: 'CTRI Clearance', dueDate: new Date(Date.now() - 80 * 24 * 60 * 60 * 1000), doneAt: new Date(Date.now() - 78 * 24 * 60 * 60 * 1000) },
    ],
  });

  const trial3 = await Trial.create({
    title: 'Comparative Trial of Simhanada Guggulu versus Placebo in Amavata (Rheumatoid Arthritis)',
    shortCode: 'NT-ARTH-03',
    phase: 'Phase II',
    condition: 'Amavata (Rheumatoid Arthritis)',
    formulation: 'Simhanada Guggulu (500mg tid) with Dashamula Kwatha',
    design: 'Randomized, Double-Blind, Placebo-Controlled',
    targetEnrollment: 80,
    status: 'IEC Pending',
    protocolVersion: '1.0',
    startDate: null,
    endDate: null,
    ctri: { number: null, registeredAt: null, prospective: true },
    visitSchedule: standardVisits,
    createdBy: piUser._id,
    milestones: [
      { name: 'Protocol Submission to Ethics Committee', dueDate: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), doneAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) },
      { name: 'Anticipated IEC Decision', dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000), doneAt: null },
    ],
  });

  const trialIds = [trial1._id, trial2._id, trial3._id];
  await User.updateMany({}, { $set: { assignedTrials: trialIds } });

  // Ethics Approvals (including 1 expiring in 22 days)
  await EthicsApproval.create([
    {
      trialId: trial1._id,
      committeeName: 'All India Institute of Ayurveda Institutional Ethics Committee (AIIA-IEC)',
      approvalNo: 'AIIA-IEC/2025/11/089',
      type: 'initial',
      approvedAt: new Date(Date.now() - 92 * 24 * 60 * 60 * 1000),
      validUntil: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
      status: 'Active',
      notes: 'Initial protocol version 2.1 approved.',
    },
    {
      trialId: trial2._id,
      committeeName: 'Institutional Ethics Committee for Clinical Research (IECCR Indore)',
      approvalNo: 'IECCR-2025-06-034',
      type: 'initial',
      approvedAt: new Date(Date.now() - 340 * 24 * 60 * 60 * 1000),
      validUntil: new Date(Date.now() + 22 * 24 * 60 * 60 * 1000),
      status: 'Active',
      notes: 'Continuing review submission required before expiry.',
    },
  ]);

  // --- 4. Load 300 Participants from demo_cohort_v1.csv (NEVER training rows!) ---
  const demoCsvPath = process.env.DEMO_COHORT_CSV_PATH
    ? path.resolve(process.env.DEMO_COHORT_CSV_PATH)
    : path.resolve(__dirname, '../../ml-service/data/demo_cohort_v1.csv');
  const demoRows = parseDemoCohortCsv(demoCsvPath);
  console.log(`[Seed] Loaded ${demoRows.length} rows from demo_cohort_v1.csv`);

  const trialSlices = [
    { trial: trial1, start: 0, count: 150, prefix: 'NT01', formulation: 'Yogaraja Guggulu', diag: 'Sandhivata (Osteoarthritis)' },
    { trial: trial2, start: 150, count: 110, prefix: 'NT02', formulation: 'Nishamalaki Kwatha', diag: 'Madhumeha (Type 2 Diabetes)' },
    { trial: trial3, start: 260, count: 40, prefix: 'NT03', formulation: 'Simhanada Guggulu', diag: 'Amavata (Rheumatoid Arthritis)' },
  ];

  const participantDocs = [];
  const rowBySubjectId = new Map();

  for (const slice of trialSlices) {
    const isPendingTrial = slice.trial.status === 'IEC Pending';
    for (let j = 0; j < slice.count; j++) {
      const row = demoRows[slice.start + j];
      const subjectId = `${slice.prefix}-${String(j + 1).padStart(4, '0')}`;
      rowBySubjectId.set(subjectId, row);

      // Spread enrollment across last ~90 days for real participantTrends curves
      const daysAgo = isPendingTrial ? null : 36 + ((j * 53) % 55);
      const enrolledAt = daysAgo ? new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000) : null;

      let status = 'Screened';
      if (!isPendingTrial) {
        if (row.dropped_out === 1) {
          status = j % 3 === 0 ? 'Lost to follow-up' : 'Withdrawn';
        } else {
          status = daysAgo >= 90 ? 'Completed' : 'Active';
        }
      }

      const consentStatus = isPendingTrial ? 'Pending' : status === 'Withdrawn' && j % 2 === 0 ? 'Withdrawn' : 'Signed';

      participantDocs.push({
        trialId: slice.trial._id,
        subjectId,
        age: Math.round(row.age),
        sex: genderToSex(row.gender),
        distanceKm: row.distance_km,
        status,
        arm: j % 2 === 0 ? 'Standard Ayurvedic Regimen' : 'Comparative Regimen',
        enrolledAt,
        consentStatus,
        ayurveda: {
          prakriti: row.prakriti.toLowerCase(),
          doshaImbalance: [`${row.dosha} Vriddhi`],
          ayurvedicDiagnosis: slice.diag,
          biomedicalDiagnosis: slice.trial.condition,
          formulation: slice.formulation,
          dosage: '500mg bid after meals',
          procedure: 'Oral administration with warm water / Sukoshna Jala',
          durationDays: 90,
        },
        dropout:
          status === 'Withdrawn' || status === 'Lost to follow-up'
            ? {
                date: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
                reason: row.distance_km > 40 ? 'Long travel distance and transit constraints' : 'Personal / scheduling constraints',
              }
            : null,
      });
    }
  }

  const insertedParticipants = await Participant.insertMany(participantDocs);
  console.log(`[Seed] Inserted ${insertedParticipants.length} participants from demo_cohort_v1.csv.`);

  // --- 5. Consents, Visits, and Adverse Events strictly consistent with CSV features ---
  const allConsents = [];
  const allVisits = [];
  const allAEs = [];
  const visitsByParticipant = new Map();
  const aesByParticipant = new Map();

  for (const p of insertedParticipants) {
    const row = rowBySubjectId.get(p.subjectId);
    const pVisits = [];
    const pAEs = [];

    if (p.consentStatus === 'Signed') {
      allConsents.push({
        participantId: p._id,
        trialId: p.trialId,
        version: '1.0',
        signedAt: p.enrolledAt || new Date(),
        method: p.age > 60 ? 'Written Paper' : 'Digital e-Consent',
        witnessName: 'Nurse Anita Sharma',
      });
    }

    if (p.enrolledAt) {
      const baseMs = p.enrolledAt.getTime();
      // Choose which visits among [1, 2, 3] are Missed to match row.missed_visits exactly.
      // Put misses on Visit 1 & 2 first so Visit 3 remains Completed whenever missed_visits < 3.
      const missedSet = new Set();
      if (row.missed_visits === 1) missedSet.add(2);
      else if (row.missed_visits === 2) {
        missedSet.add(1);
        missedSet.add(2);
      } else if (row.missed_visits >= 3) {
        missedSet.add(1);
        missedSet.add(2);
        missedSet.add(3);
      }

      // Check if compliance requires one attended early visit to be Out-of-window
      const attendedEarly = 3 - missedSet.size;
      const maxAttendedPct = (attendedEarly / 3) * 100;
      const makeOneOutOfWindow = attendedEarly > 0 && row.visit_compliance_pct < maxAttendedPct - 8;

      let outAssigned = false;
      for (const vs of standardVisits) {
        const scheduledDate = new Date(baseMs + vs.dayOffset * 24 * 60 * 60 * 1000);
        const windowStart = new Date(scheduledDate.getTime() - vs.windowDays * 24 * 60 * 60 * 1000);
        const windowEnd = new Date(scheduledDate.getTime() + vs.windowDays * 24 * 60 * 60 * 1000);

        let vStatus = 'Scheduled';
        let actualDate = null;

        if (vs.visitNo <= 3) {
          if (missedSet.has(vs.visitNo)) {
            vStatus = 'Missed';
          } else if (makeOneOutOfWindow && !outAssigned && vs.visitNo !== 3) {
            vStatus = 'Out-of-window';
            actualDate = new Date(scheduledDate.getTime() + (vs.windowDays + 2) * 24 * 60 * 60 * 1000);
            outAssigned = true;
          } else {
            vStatus = 'Completed';
            actualDate = scheduledDate;
          }
        } else if (scheduledDate < new Date()) {
          if (row.dropped_out === 1) {
            vStatus = 'Missed';
          } else {
            vStatus = 'Completed';
            actualDate = scheduledDate;
          }
        }

        const vDoc = {
          participantId: p._id,
          trialId: p.trialId,
          visitNo: vs.visitNo,
          visitName: vs.name,
          scheduledDate,
          windowStart,
          windowEnd,
          actualDate,
          status: vStatus,
        };
        allVisits.push(vDoc);
        pVisits.push(vDoc);
      }

      // Generate ae_count Adverse Events on or before Visit 3 (day +21) with exact ae_max_severity
      const v3Visit = pVisits.find((v) => v.visitNo === 3);
      const v3Date = v3Visit ? v3Visit.scheduledDate : new Date(baseMs + 28 * 24 * 60 * 60 * 1000);

      for (let k = 0; k < row.ae_count; k++) {
        const sevCode = k === 0 ? row.ae_max_severity : Math.min(row.ae_max_severity, 1);
        const sevLabel = severityCodeToLabel(sevCode);
        const onsetDate = new Date(baseMs + (5 + k * 4) * 24 * 60 * 60 * 1000);
        const boundedOnset = onsetDate > v3Date ? v3Date : onsetDate;

        const aeDoc = {
          participantId: p._id,
          trialId: p.trialId,
          onsetDate: boundedOnset,
          reportedAt: new Date(boundedOnset.getTime() + 6 * 60 * 60 * 1000),
          verbatimTerm:
            sevLabel === 'Severe'
              ? 'Marked epigastric discomfort with nausea'
              : sevLabel === 'Moderate'
              ? 'Moderate dyspepsia following morning dose'
              : 'Mild transient gastric irritation',
          coded: {
            soc: 'Gastrointestinal disorders',
            pt: sevLabel === 'Mild' ? 'Gastric irritation' : 'Dyspepsia',
            code: 'DEMO-10013946',
            dictionaryVersion: 'DEMO-MedDRA-v1',
          },
          severity: sevLabel,
          serious: false,
          causality: 'Possible',
          expected: sevLabel === 'Mild',
          outcome: 'Recovered',
          actionTaken: sevLabel === 'Moderate' ? 'Dose Reduced' : 'None',
          suspectedFormulation: p.ayurveda.formulation,
          status: 'Closed',
        };
        allAEs.push(aeDoc);
        pAEs.push(aeDoc);
      }
    }

    visitsByParticipant.set(p._id.toString(), pVisits);
    aesByParticipant.set(p._id.toString(), pAEs);
  }

  await Consent.insertMany(allConsents);
  await Visit.insertMany(allVisits);

  // Add 3 pending/historical Serious Adverse Events for active safety clock demonstrations
  const activeEnrolled = insertedParticipants.filter((p) => p.enrolledAt !== null);
  const saeDemos = [
    {
      trialId: trial1._id,
      participantId: activeEnrolled[2]._id,
      verbatimTerm: 'Acute upper gastrointestinal haemorrhage requiring hospitalization',
      soc: 'Gastrointestinal disorders',
      pt: 'Gastric ulcer haemorrhage',
      code: 'DEMO-10017865',
      criteria: ['Hospitalization / Prolongation'],
      hoursAgo: 10,
      reportedToIec: null,
    },
    {
      trialId: trial1._id,
      participantId: activeEnrolled[7]._id,
      verbatimTerm: 'Severe hypersensitivity reaction with dyspnoea',
      soc: 'Respiratory, thoracic and mediastinal disorders',
      pt: 'Dyspnoea',
      code: 'DEMO-10013968',
      criteria: ['Life-threatening', 'Hospitalization / Prolongation'],
      hoursAgo: 18,
      reportedToIec: null,
    },
    {
      trialId: trial2._id,
      participantId: activeEnrolled[160] ? activeEnrolled[160]._id : activeEnrolled[25]._id,
      verbatimTerm: 'Severe hypoglycaemia requiring observation',
      soc: 'Metabolism and nutrition disorders',
      pt: 'Hypoglycaemia',
      code: 'DEMO-10020993',
      criteria: ['Hospitalization / Prolongation'],
      hoursAgo: 120,
      reportedToIec: new Date(Date.now() - 110 * 60 * 60 * 1000),
    },
  ];
  for (const st of saeDemos) {
    const reportedAt = new Date(Date.now() - st.hoursAgo * 60 * 60 * 1000);
    allAEs.push({
      participantId: st.participantId,
      trialId: st.trialId,
      onsetDate: new Date(reportedAt.getTime() - 4 * 60 * 60 * 1000),
      reportedAt,
      verbatimTerm: st.verbatimTerm,
      coded: { soc: st.soc, pt: st.pt, code: st.code, dictionaryVersion: 'DEMO-MedDRA-v1' },
      severity: 'Severe',
      serious: true,
      seriousCriteria: st.criteria,
      causality: 'Possible',
      expected: false,
      outcome: st.hoursAgo > 100 ? 'Recovered' : 'Recovering',
      actionTaken: 'Drug Withdrawn',
      suspectedFormulation: 'Trial Regimen',
      status: st.reportedToIec ? 'Reported' : 'Open',
      deadlines: {
        initialDue: new Date(reportedAt.getTime() + 24 * 60 * 60 * 1000),
        detailedDue: new Date(reportedAt.getTime() + 14 * 24 * 60 * 60 * 1000),
      },
      reportedTo: {
        iec: st.reportedToIec,
        licensingAuthority: st.reportedToIec,
        sponsor: st.reportedToIec,
      },
    });
  }

  await AdverseEvent.insertMany(allAEs);
  console.log(`[Seed] Inserted ${allConsents.length} Consents, ${allVisits.length} Visits, ${allAEs.length} AEs.`);

  // --- 6. Live ML Batch Inference at Seed Time (NEVER hard-coded!) ---
  const eligible = activeEnrolled;
  const featurePayloads = eligible.map((p) => {
    const { features } = buildFeaturesFromRecords(
      p,
      visitsByParticipant.get(p._id.toString()) || [],
      aesByParticipant.get(p._id.toString()) || []
    );
    return features;
  });

  console.log(`[Seed] Calling live ML service /predict/batch for ${featurePayloads.length} demo_cohort_v1 participants...`);
  const mlBatchRes = await MLClient.batchPredict(featurePayloads);
  if (!mlBatchRes.available || !Array.isArray(mlBatchRes.data)) {
    throw new Error('Live ML service must be running during seed so real predictions (no hard-coded risk values) are computed.');
  }

  const riskDocs = mlBatchRes.data.map((pred, idx) => {
    const p = eligible[idx];
    const features = featurePayloads[idx];
    const norm = normalizePredictionPayload(pred, features);
    return {
      participantId: p._id,
      trialId: p.trialId,
      asOfVisitNo: 3,
      probability: norm.probability,
      band: norm.band,
      riskLevel: norm.band,
      topFactors: norm.topFactors,
      featuresSnapshot: features,
      suggestedActions: norm.suggestedActions,
      modelVersion: norm.modelVersion,
      explanationMethod: norm.explanationMethod,
      createdBy: piUser._id,
      computedAt: new Date(),
    };
  });

  await RiskPrediction.insertMany(riskDocs);
  const bandCounts = riskDocs.reduce((acc, r) => {
    acc[r.band] = (acc[r.band] || 0) + 1;
    return acc;
  }, {});
  console.log(`[Seed] Stored ${riskDocs.length} live ML RiskPredictions:`, bandCounts);

  // --- 7. Deviations & Queries ---
  await ProtocolDeviation.create([
    {
      trialId: trial1._id,
      participantId: activeEnrolled[4]._id,
      category: 'Visit Out of Window',
      description: 'Visit 2 completed outside protocol window due to regional transit disruption.',
      severity: 'Minor',
      reportedBy: coordinatorUser._id,
      correctiveAction: 'Rescheduled Visit 3 window and confirmed transit support.',
      status: 'Resolved',
      resolvedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
    },
  ]);

  await DataQuery.create([
    {
      trialId: trial1._id,
      participantId: activeEnrolled[1]._id,
      field: 'ayurveda.dosage',
      queryText: 'Confirm morning Yogaraja Guggulu dosage vs nursing CRF.',
      status: 'Open',
      raisedAt: new Date(Date.now() - 16 * 24 * 60 * 60 * 1000),
      dueAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      raisedBy: investigatorUser._id,
    },
  ]);

  // --- 8. Run Alerts Engine ---
  await AlertsService.runAlertChecks();

  // --- 9. Initial Hash-Chained Audit Log ---
  const initialAuditEntries = [
    { entity: 'Settings', entityId: settings._id, action: 'CREATE', desc: 'Default CTMS settings initialized' },
    { entity: 'Trial', entityId: trial1._id, action: 'CREATE', desc: 'Trial NT-KNEE-01 registered' },
    { entity: 'Trial', entityId: trial2._id, action: 'CREATE', desc: 'Trial NT-DIAB-02 registered' },
    { entity: 'Trial', entityId: trial3._id, action: 'CREATE', desc: 'Trial NT-ARTH-03 registered' },
  ];

  let prevHash = GENESIS_HASH;
  for (let idx = 0; idx < initialAuditEntries.length; idx++) {
    const entry = initialAuditEntries[idx];
    const at = new Date(Date.now() - (initialAuditEntries.length - idx) * 3600 * 1000);
    const hash = computeAuditHash({
      who: adminUser._id,
      entity: entry.entity,
      entityId: entry.entityId.toString(),
      action: entry.action,
      at,
      previousHash: prevHash,
    });

    await AuditLog.create({
      who: adminUser._id,
      userEmail: adminUser.email,
      userRole: adminUser.role,
      entity: entry.entity,
      entityId: entry.entityId.toString(),
      action: entry.action,
      before: null,
      after: { description: entry.desc },
      ipAddress: '127.0.0.1',
      userAgent: 'NexTrial Seed Engine/2.0',
      at,
      previousHash: prevHash,
      hash,
    });
    prevHash = hash;
  }

  console.log('\n======================================================');
  console.log('SEED COMPLETED SUCCESSFULLY (from demo_cohort_v1.csv + live ML)');
  console.log('======================================================\n');

  await disconnectDB();
  process.exit(0);
}

seed().catch((err) => {
  console.error('[Seed Error]', err);
  process.exit(1);
});
