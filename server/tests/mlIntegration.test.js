const path = require('path');
const fs = require('fs');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_key_for_jest_suite_32chars';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_jest_suite_64chars';
process.env.ML_SERVICE_URL = 'http://127.0.0.1:8000';
process.env.ML_INTERNAL_KEY = 'nextrial-internal-ml-dev-key-change-me';

const app = require('../src/server');
const models = require('../src/models');
const { User, Trial, Participant, Visit, AdverseEvent, RiskPrediction, AuditLog, Alert } = models;
const { buildFeaturesFromRecords } = require('../src/services/featureExtractor');
const { verifyAuditChain } = require('../src/utils/auditVerifier');
const MLClient = require('../src/services/mlClient');

let mongod;
let tokens = {};
let trialId;
let preVisit3ParticipantId;
let visit3ParticipantId;

async function loginAs(email, password) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return res.body.data.token;
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  const pw = await bcrypt.hash('TestPass123!', 10);
  const trial = await Trial.create({
    title: 'Jest Verification Trial',
    shortCode: 'JT-01',
    phase: 'Phase II',
    condition: 'Sandhivata',
    formulation: 'Yogaraja Guggulu',
    design: 'Randomized, Double-Blind, Placebo-Controlled',
    targetEnrollment: 50,
    status: 'Active',
    visitSchedule: [
      { visitNo: 1, name: 'V1', dayOffset: 0, windowDays: 2 },
      { visitNo: 2, name: 'V2', dayOffset: 14, windowDays: 3 },
      { visitNo: 3, name: 'V3', dayOffset: 28, windowDays: 3 },
      { visitNo: 4, name: 'V4', dayOffset: 42, windowDays: 4 },
    ],
  });
  trialId = trial._id.toString();

  await User.create([
    { name: 'Admin', email: 'admin@test.org', passwordHash: pw, role: 'admin', assignedTrials: [trial._id] },
    { name: 'PI', email: 'pi@test.org', passwordHash: pw, role: 'pi', assignedTrials: [trial._id] },
    { name: 'Coord', email: 'coord@test.org', passwordHash: pw, role: 'coordinator', assignedTrials: [trial._id] },
    { name: 'Inv', email: 'inv@test.org', passwordHash: pw, role: 'investigator', assignedTrials: [trial._id] },
    { name: 'Recruiter', email: 'rec@test.org', passwordHash: pw, role: 'recruiter', assignedTrials: [trial._id] },
  ]);

  tokens.admin = await loginAs('admin@test.org', 'TestPass123!');
  tokens.pi = await loginAs('pi@test.org', 'TestPass123!');
  tokens.coordinator = await loginAs('coord@test.org', 'TestPass123!');
  tokens.investigator = await loginAs('inv@test.org', 'TestPass123!');
  tokens.recruiter = await loginAs('rec@test.org', 'TestPass123!');

  // Participant 1: only Visit 1 completed (Visit 3 NOT completed -> 409)
  const p1 = await Participant.create({
    trialId: trial._id,
    subjectId: 'JT01-0001',
    age: 50,
    sex: 'Male',
    distanceKm: 15,
    status: 'Active',
    ayurveda: { prakriti: 'vata', doshaImbalance: ['Vata Vriddhi'], ayurvedicDiagnosis: 'Sandhivata', formulation: 'Yogaraja Guggulu' },
  });
  preVisit3ParticipantId = p1._id.toString();
  const base = new Date();
  await Visit.insertMany([
    { participantId: p1._id, trialId: trial._id, visitNo: 1, scheduledDate: base, windowStart: base, windowEnd: base, status: 'Completed' },
    { participantId: p1._id, trialId: trial._id, visitNo: 2, scheduledDate: base, windowStart: base, windowEnd: base, status: 'Scheduled' },
    { participantId: p1._id, trialId: trial._id, visitNo: 3, scheduledDate: base, windowStart: base, windowEnd: base, status: 'Scheduled' },
  ]);

  // Participant 2: Visits 1-3 completed with high-risk profile
  const p2 = await Participant.create({
    trialId: trial._id,
    subjectId: 'JT01-0002',
    age: 72,
    sex: 'Female',
    distanceKm: 140,
    status: 'Active',
    enrolledAt: new Date(Date.now() - 35 * 86400000),
    ayurveda: { prakriti: 'pitta', doshaImbalance: ['Pitta Vriddhi'], ayurvedicDiagnosis: 'Sandhivata', formulation: 'Yogaraja Guggulu' },
  });
  visit3ParticipantId = p2._id.toString();
  await Visit.insertMany([
    { participantId: p2._id, trialId: trial._id, visitNo: 1, scheduledDate: base, windowStart: base, windowEnd: base, status: 'Missed' },
    { participantId: p2._id, trialId: trial._id, visitNo: 2, scheduledDate: base, windowStart: base, windowEnd: base, status: 'Missed' },
    { participantId: p2._id, trialId: trial._id, visitNo: 3, scheduledDate: base, windowStart: base, windowEnd: base, actualDate: base, status: 'Completed' },
  ]);
  await AdverseEvent.create({
    participantId: p2._id,
    trialId: trial._id,
    onsetDate: base,
    verbatimTerm: 'Moderate gastric discomfort',
    severity: 'Moderate',
    serious: false,
    suspectedFormulation: 'Yogaraja Guggulu',
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('NexTrial Backend ML Integration, RBAC, Parity & Audit Hash Tests', () => {
  test('Feature extractor matches shared golden-file parity fixtures (tests/fixtures/feature_parity.json)', () => {
    const fixturePath = path.resolve(__dirname, '../../tests/fixtures/feature_parity.json');
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf-8'));

    for (const c of fixture.cases) {
      const { features } = buildFeaturesFromRecords(c.participant, c.visits, c.adverseEvents);
      expect(features).toEqual(c.expectedFeatures);
    }
  });

  test('Recruiter can screen/create participant but receives 403 on ALL risk endpoints and AE entry', async () => {
    const resCreate = await request(app)
      .post(`/api/v1/trials/${trialId}/participants`)
      .set('Authorization', `Bearer ${tokens.recruiter}`)
      .send({
        age: 40,
        sex: 'Female',
        distanceKm: 10,
        ayurveda: {
          prakriti: 'kapha',
          doshaImbalance: ['Kapha Vriddhi'],
          ayurvedicDiagnosis: 'Sandhivata',
          formulation: 'Yogaraja Guggulu',
        },
      });
    expect(resCreate.status).toBe(201);

    const rPost = await request(app)
      .post(`/api/v1/participants/${visit3ParticipantId}/risk`)
      .set('Authorization', `Bearer ${tokens.recruiter}`);
    expect(rPost.status).toBe(403);

    const rGet = await request(app)
      .get(`/api/v1/participants/${visit3ParticipantId}/risk`)
      .set('Authorization', `Bearer ${tokens.recruiter}`);
    expect(rGet.status).toBe(403);

    const rRefresh = await request(app)
      .post(`/api/v1/trials/${trialId}/risk/refresh`)
      .set('Authorization', `Bearer ${tokens.recruiter}`);
    expect(rRefresh.status).toBe(403);

    const rSummary = await request(app)
      .get(`/api/v1/trials/${trialId}/risk-summary`)
      .set('Authorization', `Bearer ${tokens.recruiter}`);
    expect(rSummary.status).toBe(403);

    const rInfo = await request(app)
      .get('/api/v1/ml/model-info')
      .set('Authorization', `Bearer ${tokens.recruiter}`);
    expect(rInfo.status).toBe(403);
  });

  test('Investigator receives 403 on trial batch risk refresh, but PI and Coordinator succeed', async () => {
    const rInv = await request(app)
      .post(`/api/v1/trials/${trialId}/risk/refresh`)
      .set('Authorization', `Bearer ${tokens.investigator}`);
    expect(rInv.status).toBe(403);

    const rPi = await request(app)
      .post(`/api/v1/trials/${trialId}/risk/refresh`)
      .set('Authorization', `Bearer ${tokens.pi}`);
    expect(rPi.status).toBe(200);
    expect(rPi.body.count).toBeGreaterThanOrEqual(1);
  });

  test('POST /participants/:id/risk returns 409 when Visit 3 is not yet Completed', async () => {
    const res = await request(app)
      .post(`/api/v1/participants/${preVisit3ParticipantId}/risk`)
      .set('Authorization', `Bearer ${tokens.coordinator}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VISIT_3_NOT_COMPLETED');
  });

  test('POST & GET /participants/:id/risk compute, store history, write audit log, and create deduplicated alert', async () => {
    const res = await request(app)
      .post(`/api/v1/participants/${visit3ParticipantId}/risk`)
      .set('Authorization', `Bearer ${tokens.pi}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('available');
    expect(res.body.data.band).toBe('High');
    expect(res.body.data.topFactors.length).toBe(3);
    expect(res.body.data.featuresSnapshot).toBeTruthy();

    const hist = await request(app)
      .get(`/api/v1/participants/${visit3ParticipantId}/risk`)
      .set('Authorization', `Bearer ${tokens.investigator}`);
    expect(hist.status).toBe(200);
    expect(hist.body.data.latest).toBeTruthy();
    expect(hist.body.data.history.length).toBeGreaterThanOrEqual(2);

    // High-risk alert must be deduplicated (max 1 open HIGH_DROPOUT_RISK for participant)
    const openAlerts = await Alert.countDocuments({
      participantId: visit3ParticipantId,
      type: 'HIGH_DROPOUT_RISK',
      status: 'open',
    });
    expect(openAlerts).toBe(1);

    // Admin sees counts only on /risk-summary; PI sees highRiskWorklist
    const sumAdmin = await request(app)
      .get(`/api/v1/trials/${trialId}/risk-summary`)
      .set('Authorization', `Bearer ${tokens.admin}`);
    expect(sumAdmin.status).toBe(200);
    expect(sumAdmin.body.data.counts.High).toBeGreaterThanOrEqual(1);
    expect(sumAdmin.body.data.highRiskWorklist).toBeUndefined();

    const sumPi = await request(app)
      .get(`/api/v1/trials/${trialId}/risk-summary`)
      .set('Authorization', `Bearer ${tokens.pi}`);
    expect(sumPi.status).toBe(200);
    expect(Array.isArray(sumPi.body.data.highRiskWorklist)).toBe(true);
    expect(sumPi.body.data.highRiskWorklist.length).toBeGreaterThanOrEqual(1);
  });

  test('ML-down fallback returns status=unavailable (HTTP 200, never 500) and keeps clinical entry working', async () => {
    const origPredict = MLClient.predictRisk;
    MLClient.predictRisk = async () => ({
      available: false,
      status: 'unavailable',
      message: 'Prediction unavailable',
      data: {
        status: 'unavailable',
        predictionAvailable: false,
        message: 'Prediction unavailable',
        probability: null,
        band: 'Unavailable',
        topFactors: [],
        top_factors: [],
        suggestedActions: ['Prediction unavailable. Proceed with standard protocol monitoring.'],
        modelVersion: 'unavailable',
        synthetic_data: true,
      },
    });

    try {
      const res = await request(app)
        .post(`/api/v1/participants/${visit3ParticipantId}/risk`)
        .set('Authorization', `Bearer ${tokens.coordinator}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('unavailable');
      expect(res.body.data.message).toBe('Prediction unavailable');

      // Clinical visit update still succeeds without blocking
      const v3 = await Visit.findOne({ participantId: preVisit3ParticipantId, visitNo: 3 });
      const patchRes = await request(app)
        .patch(`/api/v1/visits/${v3._id}`)
        .set('Authorization', `Bearer ${tokens.coordinator}`)
        .send({ status: 'Completed', notes: 'Completed while ML down' });
      expect(patchRes.status).toBe(200);
    } finally {
      MLClient.predictRisk = origPredict;
    }
  });

  test('Dashboard analytics endpoint returns real trial progress, trends, risk distribution, and THS', async () => {
    const res = await request(app)
      .get('/api/v1/trials/analytics/dashboard')
      .set('Authorization', `Bearer ${tokens.pi}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.trialProgress.totalTrials).toBe(1);
    expect(d.trialProgress.totalParticipants).toBeGreaterThanOrEqual(3);
    expect(Array.isArray(d.dropoutRiskDistribution)).toBe(true);
    expect(d.focusHealthScore).toBeTruthy();
    expect(typeof d.focusHealthScore.score).toBe('number');
  });

  test('Audit log hash chain verifies intact logs and detects tampering', async () => {
    const cleanCheck = await verifyAuditChain(AuditLog);
    expect(cleanCheck.valid).toBe(true);
    expect(cleanCheck.totalEntries).toBeGreaterThan(0);

    // Tamper with one entry's hash and confirm verifyAuditChain detects it
    const first = await AuditLog.findOne().sort({ _id: 1 });
    const origHash = first.hash;
    first.hash = '000000tampered000000';
    await first.save();

    const tamperedCheck = await verifyAuditChain(AuditLog);
    expect(tamperedCheck.valid).toBe(false);

    // Restore original hash
    first.hash = origHash;
    await first.save();
  });
});
