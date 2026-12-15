const { AuditLog } = require('../models');
const { GENESIS_HASH, computeAuditHash } = require('../utils/auditVerifier');

// Serialize audit writes in-process so concurrent async hooks never fork the hash chain
let auditWriteQueue = Promise.resolve();

async function _persistAudit({ who, userEmail, userRole, entity, entityId, action, before, after, req }) {
  try {
    const ipAddress = req?.ip || req?.headers?.['x-forwarded-for'] || req?.connection?.remoteAddress || '127.0.0.1';
    const userAgent = req?.headers?.['user-agent'] || '';

    const lastLog = await AuditLog.findOne().sort({ _id: -1 }).select('hash');
    const previousHash = lastLog ? lastLog.hash : GENESIS_HASH;

    const timestamp = new Date();
    const hash = computeAuditHash({
      who,
      entity,
      entityId,
      action,
      at: timestamp,
      previousHash,
    });

    await AuditLog.create({
      who,
      userEmail,
      userRole,
      entity,
      entityId: entityId.toString(),
      action,
      before: before ? JSON.parse(JSON.stringify(before)) : null,
      after: after ? JSON.parse(JSON.stringify(after)) : null,
      ipAddress,
      userAgent,
      at: timestamp,
      previousHash,
      hash,
    });
  } catch (err) {
    console.error('[Audit] Failed to persist audit record:', err.message);
  }
}

const recordAudit = (params) => {
  auditWriteQueue = auditWriteQueue.then(() => _persistAudit(params)).catch(() => {});
  return auditWriteQueue;
};

module.exports = { recordAudit };
