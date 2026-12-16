/**
 * Secure First-Administrator Bootstrap Script (for fresh cloud / production DBs).
 * Reads ADMIN_EMAIL, ADMIN_PASSWORD, and optional ADMIN_NAME from environment.
 * Never hardcodes credentials and exits safely if an active admin already exists.
 */
const path = require('path');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const { connectDB, disconnectDB } = require('../src/config/db');
const { User, Settings } = require('../src/models');

async function bootstrapAdmin() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const name = (process.env.ADMIN_NAME || 'System Administrator').trim();

  if (!email || !password || password.length < 8) {
    console.error('[Bootstrap] ADMIN_EMAIL and a strong ADMIN_PASSWORD (>= 8 chars) are required in environment.');
    process.exit(1);
  }

  await connectDB();

  const existingAdmin = await User.findOne({ role: 'admin', isActive: true, status: 'approved' });
  if (existingAdmin) {
    console.log(`[Bootstrap] Active Administrator already exists (${existingAdmin.email}). Skipping.`);
    await disconnectDB();
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const admin = await User.create({
    name,
    email,
    passwordHash,
    role: 'admin',
    status: 'approved',
    isActive: true,
    approvedAt: new Date(),
    mustChangePassword: false,
  });

  const existingSettings = await Settings.findOne({ key: 'global_ctms_settings' });
  if (!existingSettings) {
    await Settings.create({ key: 'global_ctms_settings' });
  }

  console.log(`[Bootstrap] Initial Administrator created cleanly: ${admin.email}`);
  await disconnectDB();
}

bootstrapAdmin().catch((err) => {
  console.error('[Bootstrap Error]', err.message);
  process.exit(1);
});
