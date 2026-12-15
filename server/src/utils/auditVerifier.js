const crypto = require('crypto');

const GENESIS_HASH = 'GENESIS_HASH_NEXTRIAL_2026';

/**
 * Deterministic SHA-256 computation for a single audit log entry + previousHash.
 */
function computeAuditHash({ who, entity, entityId, action, at, previousHash }) {
  const iso = at instanceof Date ? at.toISOString() : new Date(at).toISOString();
  const prev = previousHash || GENESIS_HASH;
  const payload = `${String(who)}_${entity}_${String(entityId)}_${action}_${iso}_${prev}`;
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Verifies the entire AuditLog collection hash chain in chronological (_id ascending) order.
 * Checks both link continuity (entry.previousHash === prevHash) and SHA-256 recomputation.
 */
async function verifyAuditChain(AuditLog) {
  const logs = await AuditLog.find().sort({ _id: 1 }).lean();
  let expectedPrevHash = GENESIS_HASH;

  for (let i = 0; i < logs.length; i++) {
    const entry = logs[i];
    if (!entry.hash || entry.previousHash !== expectedPrevHash) {
      return {
        valid: false,
        totalEntries: logs.length,
        brokenIndex: i,
        brokenId: entry._id,
        reason: 'Chain link previousHash mismatch',
      };
    }

    const recomputed = computeAuditHash({
      who: entry.who,
      entity: entry.entity,
      entityId: entry.entityId,
      action: entry.action,
      at: entry.at,
      previousHash: entry.previousHash,
    });

    if (recomputed !== entry.hash) {
      return {
        valid: false,
        totalEntries: logs.length,
        brokenIndex: i,
        brokenId: entry._id,
        reason: 'Entry SHA-256 hash mismatch (tampered record)',
      };
    }

    expectedPrevHash = entry.hash;
  }

  return {
    valid: true,
    totalEntries: logs.length,
    latestHash: expectedPrevHash,
  };
}

module.exports = {
  GENESIS_HASH,
  computeAuditHash,
  verifyAuditChain,
};
