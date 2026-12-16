const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const { connectDB } = require('./config/db');
const { errorHandler } = require('./middleware/errorHandler');
const { globalLimiter } = require('./middleware/rateLimit');

// Route imports
const healthRoutes = require('./routes/healthRoutes');
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const trialRoutes = require('./routes/trialRoutes');
const regulatoryRoutes = require('./routes/regulatoryRoutes');
const participantRoutes = require('./routes/participantRoutes');
const visitRoutes = require('./routes/visitRoutes');
const safetyRoutes = require('./routes/safetyRoutes');
const qualityRoutes = require('./routes/qualityRoutes');
const mlRoutes = require('./routes/mlRoutes');
const interopRoutes = require('./routes/interopRoutes');
const alertRoutes = require('./routes/alertRoutes');
const auditRoutes = require('./routes/auditRoutes');
const settingsRoutes = require('./routes/settingsRoutes');

const app = express();
app.set('trust proxy', 1);

const useSecureTransport = process.env.COOKIE_SECURE === 'true';

// Security and standard middlewares (configured to allow local HTTP & offline LAN demo cleanly)
app.use(
  helmet({
    crossOriginOpenerPolicy: false,
    contentSecurityPolicy: useSecureTransport
      ? undefined
      : {
          useDefaults: true,
          directives: {
            'upgrade-insecure-requests': null,
          },
        },
  })
);

const configuredOrigins = (process.env.CORS_ORIGINS || process.env.CLIENT_URL || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const defaultOrigins =
  process.env.NODE_ENV !== 'production' || configuredOrigins.length === 0
    ? ['http://localhost:3000', 'http://127.0.0.1:3000']
    : [];
const allowedOrigins = new Set([...defaultOrigins, ...configuredOrigins]);
const lanModeEnabled = process.env.LAN_MODE === 'true';
const lanOriginPattern = /^http:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|localhost|127\.0\.0\.1)(:\d+)?$/i;

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.has(origin) || allowedOrigins.has('*')) {
        return callback(null, true);
      }
      if (lanModeEnabled && lanOriginPattern.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} blocked by CORS policy`));
    },
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Global rate limiting
app.use('/api', globalLimiter);

// API Routes
app.use('/api/v1', healthRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/trials', trialRoutes);
app.use('/api/v1', regulatoryRoutes);
app.use('/api/v1', participantRoutes);
app.use('/api/v1', visitRoutes);
app.use('/api/v1', safetyRoutes);
app.use('/api/v1', qualityRoutes);
app.use('/api/v1', mlRoutes);
app.use('/api/v1', interopRoutes);
app.use('/api/v1/alerts', alertRoutes);
app.use('/api/v1/audit', auditRoutes);
app.use('/api/v1/settings', settingsRoutes);

// Optional static frontend serving when SERVE_STATIC=true
const clientDistDir = process.env.CLIENT_DIST_DIR || path.resolve(__dirname, '../../client/dist');
if (process.env.SERVE_STATIC === 'true' && fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));
  app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

// Central error handling
app.use(errorHandler);

const PORT = Number(process.env.PORT || 5000);
const HOST = process.env.HOST || '0.0.0.0';

function validateProductionEnv() {
  const isProd = process.env.NODE_ENV === 'production';
  const defaultJwt = 'super_secret_jwt_key_replace_in_production_32chars!';
  const defaultRefresh = 'super_secret_refresh_key_replace_in_production_64chars!';
  if (isProd && (!process.env.JWT_SECRET || process.env.JWT_SECRET === defaultJwt)) {
    console.warn('[NexTrial API] WARNING: Using default fallback JWT_SECRET in production. Set a strong secret in .env.');
  }
  if (isProd && (!process.env.JWT_REFRESH_SECRET || process.env.JWT_REFRESH_SECRET === defaultRefresh)) {
    console.warn('[NexTrial API] WARNING: Using default fallback JWT_REFRESH_SECRET in production. Set a strong secret in .env.');
  }
}

// Start server after DB connection
const startServer = async () => {
  try {
    validateProductionEnv();
    await connectDB();
    app.listen(PORT, HOST, () => {
      console.log(`[NexTrial API] Listening on http://${HOST}:${PORT}/api/v1`);
      console.log(`[NexTrial API] Health check at http://127.0.0.1:${PORT}/api/v1/health`);
    });
  } catch (err) {
    console.error('[NexTrial API] Startup failed:', err.message);
    process.exit(1);
  }
};

if (require.main === module) {
  startServer();
}

module.exports = app;
