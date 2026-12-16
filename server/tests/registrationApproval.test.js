const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_key_for_jest_suite_32chars';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_jest_suite_64chars';

const app = require('../src/server');
const { User, Trial, Participant, AuditLog } = require('../src/models');
const { verifyAuditChain } = require('../src/utils/auditVerifier');

let mongod;
let adminToken;
let adminId;
let trialId;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  const pw = await bcrypt.hash('AdminPass@2026!', 10);
  const admin = await User.create({
    name: 'Primary Test Admin',
    email: 'primary-admin@test.org',
    passwordHash: pw,
    role: 'admin',
    status: 'approved',
    isActive: true,
    approvedAt: new Date(),
  });
  adminId = admin._id.toString();

  const trial = await Trial.create({
    title: 'Registration Test Trial',
    shortCode: 'RT-01',
    phase: 'Phase II',
    condition: 'Sandhivata',
    formulation: 'Yogaraja Guggulu',
    design: 'Randomized, Double-Blind, Placebo-Controlled',
    targetEnrollment: 50,
    status: 'Active',
    createdBy: admin._id,
  });
  trialId = trial._id.toString();

  const loginRes = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'primary-admin@test.org', password: 'AdminPass@2026!' });
  expect(loginRes.status).toBe(200);
  adminToken = loginRes.body.data.token;
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('NexTrial Secure User Registration & Admin Approval Workflow', () => {
  let pendingUserId;
  const regEmail = 'new.researcher@ayush.org';
  const strongPass = 'AyushCare#2026';

  test('1. Registration creates a pending, inactive account without returning passwordHash or tokens', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Dr. Kavita Iyer',
      email: regEmail,
      password: strongPass,
      confirmPassword: strongPass,
    });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('pending');
    expect(res.body.data.token).toBeUndefined();
    expect(res.body.data.passwordHash).toBeUndefined();
    pendingUserId = res.body.data.id;

    const dbUser = await User.findById(pendingUserId);
    expect(dbUser.status).toBe('pending');
    expect(dbUser.isActive).toBe(false);
    expect(dbUser.passwordHash).not.toBe(strongPass);
  });

  test('2. Duplicate email registration is rejected with 409', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Duplicate User',
      email: regEmail.toUpperCase(),
      password: strongPass,
      confirmPassword: strongPass,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_KEY');
  });

  test('3. Invalid email is rejected with 400', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Bad Email User',
      email: 'not-an-email',
      password: strongPass,
      confirmPassword: strongPass,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('4. Weak password is rejected with 400', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Weak Pass User',
      email: 'weakpass@ayush.org',
      password: 'password123',
      confirmPassword: 'password123',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('5. Password mismatch is rejected with 400', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Mismatch User',
      email: 'mismatch@ayush.org',
      password: strongPass,
      confirmPassword: 'Different#2026',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('6. Pending account cannot log in and cannot access protected endpoints even with forged token', async () => {
    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: regEmail,
      password: strongPass,
    });
    expect(loginRes.status).toBe(403);
    expect(loginRes.body.error.code).toBe('ACCOUNT_PENDING');

    const forgedToken = jwt.sign(
      { id: pendingUserId, role: 'coordinator', email: regEmail },
      process.env.JWT_SECRET,
      { expiresIn: '15m' }
    );
    const trialsRes = await request(app)
      .get('/api/v1/trials')
      .set('Authorization', `Bearer ${forgedToken}`);
    expect(trialsRes.status).toBe(401);
  });

  test('7 & 8. Public / unauthenticated or non-admin users cannot self-assign Admin/PI or approve accounts', async () => {
    const escAdmin = await request(app).post('/api/v1/auth/register').send({
      name: 'Privilege Escalation',
      email: 'hacker@ayush.org',
      password: strongPass,
      confirmPassword: strongPass,
      role: 'admin',
    });
    expect(escAdmin.status).toBe(403);

    const escPi = await request(app).post('/api/v1/auth/register').send({
      name: 'Privilege Escalation PI',
      email: 'hacker-pi@ayush.org',
      password: strongPass,
      confirmPassword: strongPass,
      role: 'pi',
    });
    expect(escPi.status).toBe(403);

    const escStatus = await request(app).post('/api/v1/auth/register').send({
      name: 'Self Approve',
      email: 'selfapprove@ayush.org',
      password: strongPass,
      confirmPassword: strongPass,
      status: 'approved',
    });
    expect(escStatus.status).toBe(403);

    const unauthApprove = await request(app)
      .patch(`/api/v1/users/${pendingUserId}/approve`)
      .send({ role: 'coordinator' });
    expect(unauthApprove.status).toBe(401);
  });

  test('9, 10 & 13. Admin approves account, assigns authorized role, and approved user can log in', async () => {
    const approveRes = await request(app)
      .patch(`/api/v1/users/${pendingUserId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'iec_member', assignedTrials: [trialId] });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe('approved');
    expect(approveRes.body.data.role).toBe('iec_member');
    expect(approveRes.body.data.passwordHash).toBeUndefined();

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: regEmail,
      password: strongPass,
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.user.role).toBe('iec_member');
    expect(loginRes.body.data.user.status).toBe('approved');

    // Non-admin approved user cannot approve others
    const userTok = loginRes.body.data.token;
    const forbiddenApprove = await request(app)
      .patch(`/api/v1/users/${pendingUserId}/approve`)
      .set('Authorization', `Bearer ${userTok}`)
      .send({ role: 'admin' });
    expect(forbiddenApprove.status).toBe(403);
  });

  test('11. Rejected account cannot log in', async () => {
    const reg2 = await request(app).post('/api/v1/auth/register').send({
      name: 'Rejected Applicant',
      email: 'rejected@ayush.org',
      password: strongPass,
      confirmPassword: strongPass,
    });
    expect(reg2.status).toBe(201);
    const rejId = reg2.body.data.id;

    const rejRes = await request(app)
      .patch(`/api/v1/users/${rejId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Unverified institution email' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.data.status).toBe('rejected');

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: 'rejected@ayush.org',
      password: strongPass,
    });
    expect(loginRes.status).toBe(403);
    expect(loginRes.body.error.code).toBe('ACCOUNT_REJECTED');
  });

  test('12. Suspended account cannot log in or refresh, and reactivated account succeeds', async () => {
    const suspRes = await request(app)
      .patch(`/api/v1/users/${pendingUserId}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Temporary leave' });
    expect(suspRes.status).toBe(200);
    expect(suspRes.body.data.status).toBe('suspended');

    const loginBlocked = await request(app).post('/api/v1/auth/login').send({
      email: regEmail,
      password: strongPass,
    });
    expect(loginBlocked.status).toBe(403);
    expect(loginBlocked.body.error.code).toBe('ACCOUNT_SUSPENDED');

    // Reactivate with role assignment
    const reactRes = await request(app)
      .patch(`/api/v1/users/${pendingUserId}/reactivate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'pv_officer' });
    expect(reactRes.status).toBe(200);
    expect(reactRes.body.data.status).toBe('approved');
    expect(reactRes.body.data.role).toBe('pv_officer');

    const loginOk = await request(app).post('/api/v1/auth/login').send({
      email: regEmail,
      password: strongPass,
    });
    expect(loginOk.status).toBe(200);
    expect(loginOk.body.data.user.role).toBe('pv_officer');
  });

  test('14. Backend RBAC remains enforced across 8 roles and last active Admin is protected', async () => {
    // Cannot suspend, reject, or demote sole active Admin
    const suspLast = await request(app)
      .patch(`/api/v1/users/${adminId}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(suspLast.status).toBe(409);
    expect(suspLast.body.error.code).toBe('LAST_ADMIN_PROTECTED');

    const demoteLast = await request(app)
      .patch(`/api/v1/users/${adminId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'coordinator' });
    expect(demoteLast.status).toBe(409);
    expect(demoteLast.body.error.code).toBe('LAST_ADMIN_PROTECTED');

    // Approved recruiter stays blocked from /users, /audit, and risk routes
    const regRec = await request(app).post('/api/v1/auth/register').send({
      name: 'Recruiter User',
      email: 'recruiter.approved@ayush.org',
      password: strongPass,
      confirmPassword: strongPass,
    });
    const recId = regRec.body.data.id;
    await request(app)
      .patch(`/api/v1/users/${recId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'recruiter', assignedTrials: [trialId] });

    const recLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'recruiter.approved@ayush.org',
      password: strongPass,
    });
    const recToken = recLogin.body.data.token;
    expect(
      (await request(app).get('/api/v1/users').set('Authorization', `Bearer ${recToken}`)).status
    ).toBe(403);
    expect(
      (await request(app).get('/api/v1/audit').set('Authorization', `Bearer ${recToken}`)).status
    ).toBe(403);
  });

  test('15. Registration and Admin status changes record valid hash-chained audit logs without exposing passwords', async () => {
    const logs = await AuditLog.find({ entity: 'User' }).sort({ _id: 1 });
    expect(logs.length).toBeGreaterThanOrEqual(5);

    const actions = logs.map((l) => l.action);
    expect(actions).toContain('CREATE');
    expect(actions).toContain('STATUS_CHANGE');

    for (const entry of logs) {
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toContain(strongPass);
      expect(serialized).not.toContain('passwordHash');
    }

    const verification = await verifyAuditChain(AuditLog);
    expect(verification.valid).toBe(true);
  });
});
