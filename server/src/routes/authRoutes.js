const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { User } = require('../models');
const { authLimiter, registerLimiter } = require('../middleware/rateLimit');
const { authenticate } = require('../middleware/auth');
const { recordAudit } = require('../middleware/audit');

const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_replace_in_production_32chars!';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'super_secret_refresh_key_replace_in_production_64chars!';

const PASSWORD_POLICY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).{8,128}$/;

function getRefreshCookieOptions() {
  const isSecure = process.env.COOKIE_SECURE === 'true';
  const sameSite = process.env.COOKIE_SAMESITE || (isSecure ? 'none' : 'lax');
  return {
    httpOnly: true,
    secure: isSecure,
    sameSite,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6),
});

const registerSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(100),
    email: z.string().trim().email('Please provide a valid email address'),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters long')
      .max(128)
      .regex(
        PASSWORD_POLICY_REGEX,
        'Password must include uppercase, lowercase, number, and special character'
      ),
    confirmPassword: z.string().min(1, 'Password confirmation is required'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

function statusDeniedResponse(res, effectiveStatus) {
  const messages = {
    pending: {
      code: 'ACCOUNT_PENDING',
      message: 'Your registration is pending administrator approval. Please wait until an administrator approves your account.',
    },
    rejected: {
      code: 'ACCOUNT_REJECTED',
      message: 'Your account registration was rejected. Contact your system administrator for assistance.',
    },
    suspended: {
      code: 'ACCOUNT_SUSPENDED',
      message: 'Your account has been suspended. Contact your system administrator.',
    },
  };
  const info = messages[effectiveStatus] || messages.suspended;
  return res.status(403).json({ error: info });
}

// POST /auth/register (Public user registration -> always starts Pending; never auto-privileged)
router.post('/register', registerLimiter, async (req, res, next) => {
  try {
    // Reject explicit attempts to self-assign privileged roles or pre-approve status
    if (req.body && req.body.role !== undefined) {
      const requestedRole = String(req.body.role).toLowerCase();
      if (['admin', 'pi'].includes(requestedRole)) {
        return res.status(403).json({
          error: {
            code: 'FORBIDDEN',
            message: 'Public registration cannot request Administrator or Principal Investigator roles.',
          },
        });
      }
    }
    if (req.body && (req.body.status !== undefined || req.body.isActive !== undefined)) {
      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Client-supplied account status or activation flags are not permitted during registration.',
        },
      });
    }

    const parse = registerSchema.safeParse(req.body);
    if (!parse.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parse.error.issues[0]?.message || 'Invalid registration details',
          details: parse.error.issues,
        },
      });
    }

    const { name, email, password } = parse.data;
    const normalizedEmail = email.toLowerCase();

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({
        error: {
          code: 'DUPLICATE_KEY',
          message: 'An account with this email address already exists.',
        },
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    // Server strictly enforces pending status, inactive state, and unprivileged baseline placeholder role
    const user = await User.create({
      name,
      email: normalizedEmail,
      passwordHash,
      role: 'recruiter',
      status: 'pending',
      isActive: false,
      mustChangePassword: false,
      registeredAt: new Date(),
    });

    await recordAudit({
      who: user._id,
      userEmail: user.email,
      userRole: 'pending_registration',
      entity: 'User',
      entityId: user._id,
      action: 'CREATE',
      before: null,
      after: {
        name: user.name,
        email: user.email,
        status: user.status,
      },
      req,
    });

    return res.status(201).json({
      success: true,
      message: 'Registration submitted successfully. Your account is pending administrator approval.',
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        status: user.status,
        registeredAt: user.registeredAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /auth/login
router.post('/login', authLimiter, async (req, res, next) => {
  try {
    const parse = loginSchema.safeParse(req.body);
    if (!parse.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid email or password format', details: parse.error.issues },
      });
    }

    const { email, password } = parse.data;
    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' },
      });
    }

    // Check account lockout
    if (user.lockUntil && user.lockUntil > new Date()) {
      const waitMinutes = Math.ceil((user.lockUntil - new Date()) / 60000);
      return res.status(423).json({
        error: {
          code: 'ACCOUNT_LOCKED',
          message: `Account is temporarily locked due to 5 consecutive failed attempts. Please retry in ${waitMinutes} minutes.`,
        },
      });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= 5) {
        user.lockUntil = new Date(Date.now() + 30 * 60 * 1000);
      }
      await user.save();

      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid email or password',
          details: { attemptsRemaining: Math.max(0, 5 - user.failedLoginAttempts) },
        },
      });
    }

    // Enforce account approval status AFTER verifying password
    const effectiveStatus = User.getEffectiveStatus(user);
    if (!user.isActive || effectiveStatus !== 'approved') {
      return statusDeniedResponse(res, effectiveStatus === 'approved' ? 'suspended' : effectiveStatus);
    }

    // Reset failed attempts on success
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.lastLoginAt = new Date();
    await user.save();

    const accessToken = jwt.sign(
      { id: user._id, role: user.role, email: user.email },
      JWT_SECRET,
      { expiresIn: '15m' }
    );

    const refreshToken = jwt.sign(
      { id: user._id },
      JWT_REFRESH_SECRET,
      { expiresIn: '7d' }
    );

    res.cookie('refreshToken', refreshToken, getRefreshCookieOptions());

    res.status(200).json({
      success: true,
      data: {
        token: accessToken,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: effectiveStatus,
          assignedTrials: user.assignedTrials,
          mustChangePassword: user.mustChangePassword,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /auth/refresh
router.post('/refresh', async (req, res, next) => {
  try {
    const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken;
    if (!refreshToken) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Refresh token missing (cookie or body)' },
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(refreshToken, JWT_REFRESH_SECRET);
    } catch (err) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Refresh token expired or invalid' },
      });
    }

    const user = await User.findById(decoded.id);
    const effectiveStatus = User.getEffectiveStatus(user);
    if (!user || !user.isActive || effectiveStatus !== 'approved') {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'User not found, not approved, or inactive' },
      });
    }

    const newAccessToken = jwt.sign(
      { id: user._id, role: user.role, email: user.email },
      JWT_SECRET,
      { expiresIn: '15m' }
    );

    res.status(200).json({
      success: true,
      data: {
        token: newAccessToken,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: effectiveStatus,
          assignedTrials: user.assignedTrials,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /auth/logout
router.post('/logout', (req, res) => {
  const opts = getRefreshCookieOptions();
  res.clearCookie('refreshToken', {
    httpOnly: opts.httpOnly,
    secure: opts.secure,
    sameSite: opts.sameSite,
  });
  res.status(200).json({ success: true, message: 'Logged out successfully' });
});

// GET /auth/me
router.get('/me', authenticate, (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      id: req.user._id,
      name: req.user.name,
      email: req.user.email,
      role: req.user.role,
      status: User.getEffectiveStatus(req.user),
      assignedTrials: req.user.assignedTrials,
      mustChangePassword: req.user.mustChangePassword,
      lastLoginAt: req.user.lastLoginAt,
    },
  });
});

// POST /auth/change-password
router.post('/change-password', authenticate, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword || !PASSWORD_POLICY_REGEX.test(newPassword)) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'New password must be >= 8 chars with uppercase, lowercase, number, and special character',
        },
      });
    }

    const user = await User.findById(req.user._id);
    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Current password incorrect' },
      });
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    user.mustChangePassword = false;
    await user.save();

    await recordAudit({
      who: user._id,
      userEmail: user.email,
      userRole: user.role,
      entity: 'User',
      entityId: user._id,
      action: 'UPDATE',
      before: { mustChangePassword: true },
      after: { mustChangePassword: false },
      req,
    });

    res.status(200).json({ success: true, message: 'Password updated successfully' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
