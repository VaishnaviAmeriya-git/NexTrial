const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { User, Trial } = require('../models');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { recordAudit } = require('../middleware/audit');

const router = express.Router();

router.use(authenticate);
router.use(authorize(['admin']));

const ROLE_ENUM = User.ALL_ROLES;
const STATUS_ENUM = User.USER_STATUSES;

const userCreateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  role: z.enum(ROLE_ENUM),
  assignedTrials: z.array(z.string()).optional(),
});

const approveSchema = z.object({
  role: z.enum(ROLE_ENUM),
  assignedTrials: z.array(z.string()).optional(),
});

const reasonSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

/**
 * Ensures at least one approved, active administrator remains in the system.
 */
async function ensureNotLastActiveAdmin(targetUser) {
  const effectiveStatus = User.getEffectiveStatus(targetUser);
  const isTargetActiveAdmin =
    targetUser.role === 'admin' && targetUser.isActive && effectiveStatus === 'approved';
  if (!isTargetActiveAdmin) return true;

  const activeAdminCount = await User.countDocuments({
    role: 'admin',
    isActive: true,
    $or: [{ status: 'approved' }, { status: { $exists: false } }],
  });
  return activeAdminCount > 1;
}

function sanitizeUser(userDoc) {
  const obj = typeof userDoc.toObject === 'function' ? userDoc.toObject() : { ...userDoc };
  delete obj.passwordHash;
  obj.status = User.getEffectiveStatus(obj);
  return obj;
}

// GET /users (paginated + optional ?status=... + status counts)
router.get('/', async (req, res, next) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 50;
    const skip = (page - 1) * limit;

    const filter = {};
    if (req.query.status && STATUS_ENUM.includes(String(req.query.status).toLowerCase())) {
      const requested = String(req.query.status).toLowerCase();
      if (requested === 'approved') {
        filter.$or = [{ status: 'approved' }, { status: { $exists: false }, isActive: true }];
      } else {
        filter.status = requested;
      }
    }

    const [users, total, allForCounts] = await Promise.all([
      User.find(filter)
        .select('-passwordHash')
        .populate('assignedTrials', 'title shortCode status')
        .populate('approvedBy', 'name email')
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: -1 }),
      User.countDocuments(filter),
      User.find().select('status isActive'),
    ]);

    const counts = { pending: 0, approved: 0, rejected: 0, suspended: 0 };
    for (const u of allForCounts) {
      const st = User.getEffectiveStatus(u);
      if (counts[st] !== undefined) counts[st]++;
    }

    res.status(200).json({
      success: true,
      data: users.map(sanitizeUser),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        counts,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /users (Admin-created account -> approved immediately)
router.post('/', async (req, res, next) => {
  try {
    const parse = userCreateSchema.safeParse(req.body);
    if (!parse.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid user payload', details: parse.error.issues },
      });
    }

    const { name, email, password, role, assignedTrials } = parse.data;
    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      return res.status(409).json({
        error: { code: 'DUPLICATE_KEY', message: 'A user with this email already exists' },
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      passwordHash,
      role,
      status: 'approved',
      isActive: true,
      approvedAt: new Date(),
      approvedBy: req.user._id,
      assignedTrials: assignedTrials || [],
      mustChangePassword: true,
    });

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'User',
      entityId: user._id,
      action: 'CREATE',
      before: null,
      after: { name: user.name, email: user.email, role: user.role, status: user.status },
      req,
    });

    res.status(201).json({
      success: true,
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        assignedTrials: user.assignedTrials,
        mustChangePassword: user.mustChangePassword,
      },
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /users/:id/approve (Admin approves pending/rejected account & assigns authorized role)
router.patch('/:id/approve', async (req, res, next) => {
  try {
    const parse = approveSchema.safeParse(req.body);
    if (!parse.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Valid authorized role is required for approval', details: parse.error.issues },
      });
    }

    const user = await User.findById(req.params.id).select('-passwordHash');
    if (!user) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
    }

    const { role, assignedTrials } = parse.data;
    const before = {
      role: user.role,
      status: User.getEffectiveStatus(user),
      isActive: user.isActive,
      assignedTrials: user.assignedTrials,
    };

    user.role = role;
    user.status = 'approved';
    user.isActive = true;
    user.approvedAt = new Date();
    user.approvedBy = req.user._id;
    user.rejectedAt = null;
    user.rejectedBy = null;
    user.rejectionReason = null;
    user.suspendedAt = null;
    user.suspendedBy = null;
    user.suspensionReason = null;
    if (Array.isArray(assignedTrials)) {
      user.assignedTrials = assignedTrials;
    } else if (role !== 'admin' && (!user.assignedTrials || user.assignedTrials.length === 0)) {
      // Assign existing trials if none explicitly provided so newly approved trial staff can inspect trials immediately
      const existingTrials = await Trial.find().select('_id').limit(20);
      user.assignedTrials = existingTrials.map((t) => t._id);
    }

    await user.save();

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'User',
      entityId: user._id,
      action: 'STATUS_CHANGE',
      before,
      after: {
        role: user.role,
        status: user.status,
        isActive: user.isActive,
        assignedTrials: user.assignedTrials,
      },
      req,
    });

    res.status(200).json({ success: true, data: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

// PATCH /users/:id/reject
router.patch('/:id/reject', async (req, res, next) => {
  try {
    const parse = reasonSchema.safeParse(req.body || {});
    if (!parse.success) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid rejection payload' } });
    }

    const user = await User.findById(req.params.id).select('-passwordHash');
    if (!user) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
    }

    const canModify = await ensureNotLastActiveAdmin(user);
    if (!canModify) {
      return res.status(409).json({
        error: { code: 'LAST_ADMIN_PROTECTED', message: 'Cannot reject or disable the last active Administrator.' },
      });
    }

    const before = { role: user.role, status: User.getEffectiveStatus(user), isActive: user.isActive };

    user.status = 'rejected';
    user.isActive = false;
    user.rejectedAt = new Date();
    user.rejectedBy = req.user._id;
    user.rejectionReason = parse.data.reason || 'Registration rejected by administrator';
    await user.save();

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'User',
      entityId: user._id,
      action: 'STATUS_CHANGE',
      before,
      after: { role: user.role, status: user.status, isActive: user.isActive, rejectionReason: user.rejectionReason },
      req,
    });

    res.status(200).json({ success: true, data: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

// PATCH /users/:id/suspend
router.patch('/:id/suspend', async (req, res, next) => {
  try {
    const parse = reasonSchema.safeParse(req.body || {});
    if (!parse.success) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid suspension payload' } });
    }

    const user = await User.findById(req.params.id).select('-passwordHash');
    if (!user) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
    }

    const canModify = await ensureNotLastActiveAdmin(user);
    if (!canModify) {
      return res.status(409).json({
        error: { code: 'LAST_ADMIN_PROTECTED', message: 'Cannot suspend or remove the last active Administrator.' },
      });
    }

    const before = { role: user.role, status: User.getEffectiveStatus(user), isActive: user.isActive };

    user.status = 'suspended';
    user.isActive = false;
    user.suspendedAt = new Date();
    user.suspendedBy = req.user._id;
    user.suspensionReason = parse.data.reason || 'Account suspended by administrator';
    await user.save();

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'User',
      entityId: user._id,
      action: 'STATUS_CHANGE',
      before,
      after: { role: user.role, status: user.status, isActive: user.isActive, suspensionReason: user.suspensionReason },
      req,
    });

    res.status(200).json({ success: true, data: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

// PATCH /users/:id/reactivate
router.patch('/:id/reactivate', async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id).select('-passwordHash');
    if (!user) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
    }

    const before = { role: user.role, status: User.getEffectiveStatus(user), isActive: user.isActive };

    if (req.body?.role && ROLE_ENUM.includes(req.body.role)) {
      user.role = req.body.role;
    }
    user.status = 'approved';
    user.isActive = true;
    user.approvedAt = new Date();
    user.approvedBy = req.user._id;
    user.suspendedAt = null;
    user.suspendedBy = null;
    user.suspensionReason = null;
    await user.save();

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'User',
      entityId: user._id,
      action: 'STATUS_CHANGE',
      before,
      after: { role: user.role, status: user.status, isActive: user.isActive },
      req,
    });

    res.status(200).json({ success: true, data: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

// PATCH /users/:id
router.patch('/:id', async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'User not found' },
      });
    }

    const before = {
      name: user.name,
      role: user.role,
      status: User.getEffectiveStatus(user),
      isActive: user.isActive,
      assignedTrials: user.assignedTrials,
    };

    const wantsRoleChange = req.body.role && req.body.role !== 'admin';
    const wantsDisable =
      req.body.isActive === false || (req.body.status && req.body.status !== 'approved');
    if (wantsRoleChange || wantsDisable) {
      const canModify = await ensureNotLastActiveAdmin(user);
      if (!canModify) {
        return res.status(409).json({
          error: {
            code: 'LAST_ADMIN_PROTECTED',
            message: 'Cannot remove role or deactivate the last active Administrator.',
          },
        });
      }
    }

    if (req.body.name) user.name = String(req.body.name).trim();
    if (req.body.role) {
      if (!ROLE_ENUM.includes(req.body.role)) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid role' } });
      }
      user.role = req.body.role;
    }
    if (req.body.status) {
      if (!STATUS_ENUM.includes(req.body.status)) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid status' } });
      }
      user.status = req.body.status;
      user.isActive = req.body.status === 'approved';
    } else if (typeof req.body.isActive === 'boolean') {
      user.isActive = req.body.isActive;
      user.status = req.body.isActive ? 'approved' : 'suspended';
    }
    if (Array.isArray(req.body.assignedTrials)) user.assignedTrials = req.body.assignedTrials;
    if (req.body.password && req.body.password.length >= 8) {
      user.passwordHash = await bcrypt.hash(req.body.password, 12);
    }

    await user.save();

    await recordAudit({
      who: req.user._id,
      userEmail: req.user.email,
      userRole: req.user.role,
      entity: 'User',
      entityId: user._id,
      action: 'UPDATE',
      before,
      after: {
        name: user.name,
        role: user.role,
        status: User.getEffectiveStatus(user),
        isActive: user.isActive,
        assignedTrials: user.assignedTrials,
      },
      req,
    });

    res.status(200).json({
      success: true,
      data: sanitizeUser(user),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
