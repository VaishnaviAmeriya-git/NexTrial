const mongoose = require('mongoose');

const ALL_ROLES = ['admin', 'pi', 'coordinator', 'investigator', 'recruiter', 'iec_member', 'pv_officer', 'dsmb'];
const USER_STATUSES = ['pending', 'approved', 'rejected', 'suspended'];

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      required: true,
      enum: ALL_ROLES,
      default: 'recruiter',
    },
    status: {
      type: String,
      required: true,
      enum: USER_STATUSES,
      default: 'approved',
      index: true,
    },
    assignedTrials: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Trial',
      },
    ],
    isActive: {
      type: Boolean,
      default: true,
    },
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    registeredAt: {
      type: Date,
      default: Date.now,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
    },
    suspendedAt: {
      type: Date,
      default: null,
    },
    suspendedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    suspensionReason: {
      type: String,
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    failedLoginAttempts: {
      type: Number,
      default: 0,
    },
    lockUntil: {
      type: Date,
      default: null,
    },
    softDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  { timestamps: true }
);

function getEffectiveStatus(user) {
  if (!user) return 'suspended';
  if (user.status && USER_STATUSES.includes(user.status)) {
    return user.status;
  }
  return user.isActive ? 'approved' : 'suspended';
}

// Exclude softDeleted by default unless explicitly requested
userSchema.pre(/^find/, function (next) {
  if (this.getQuery().softDeleted === undefined) {
    this.where({ softDeleted: false });
  }
  next();
});

const User = mongoose.model('User', userSchema);
User.ALL_ROLES = ALL_ROLES;
User.USER_STATUSES = USER_STATUSES;
User.getEffectiveStatus = getEffectiveStatus;

module.exports = User;
