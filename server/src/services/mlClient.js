const axios = require('axios');

const DEFAULT_INTERNAL_KEY = 'nextrial-internal-ml-dev-key-change-me';

function getInternalHeaders() {
  const key = process.env.ML_INTERNAL_KEY || DEFAULT_INTERNAL_KEY;
  return { 'X-Internal-Key': key };
}

async function getMlUrl() {
  const candidates = [...new Set([process.env.ML_SERVICE_URL, 'http://127.0.0.1:8000', 'http://localhost:8000'].filter(Boolean))];
  for (const url of candidates) {
    try {
      const r = await axios.get(`${url}/health`, { timeout: 600 });
      if (r.status === 200) return url;
    } catch (e) {}
  }
  return candidates[0] || 'http://127.0.0.1:8000';
}

class MLClient {
  /**
   * Predict dropout risk for a participant using anonymized features only.
   * Never throws; returns { available: false, status: 'unavailable' } on error or >3s timeout.
   */
  static async predictRisk(features) {
    try {
      const mlUrl = await getMlUrl();
      const response = await axios.post(`${mlUrl}/predict`, features, {
        headers: getInternalHeaders(),
        timeout: 3000,
      });
      return {
        available: true,
        status: 'available',
        data: response.data,
      };
    } catch (err) {
      console.warn(`[MLClient] Prediction service unreachable: ${err.message}. Providing graceful fallback.`);
      return {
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
      };
    }
  }

  /**
   * Batch predict dropout risk (up to 500 rows)
   */
  static async batchPredict(participants, timeoutMs = 15000) {
    try {
      const mlUrl = await getMlUrl();
      const response = await axios.post(
        `${mlUrl}/predict/batch`,
        { participants },
        {
          headers: getInternalHeaders(),
          timeout: timeoutMs,
        }
      );
      return {
        available: true,
        status: 'available',
        data: response.data,
      };
    } catch (err) {
      console.warn(`[MLClient] Batch prediction failed: ${err.message}`);
      return {
        available: false,
        status: 'unavailable',
        message: 'Prediction unavailable',
        data: participants.map((p) => ({
          participant_id: p.participant_id || p.participantId,
          status: 'unavailable',
          probability: null,
          band: 'Unavailable',
          topFactors: [],
          top_factors: [],
          suggestedActions: [],
        })),
      };
    }
  }

  /**
   * Retrieve ML model info and metrics
   */
  static async getModelInfo() {
    try {
      const mlUrl = await getMlUrl();
      const response = await axios.get(`${mlUrl}/model-info`, {
        headers: getInternalHeaders(),
        timeout: 3000,
      });
      return { available: true, status: 'available', data: response.data };
    } catch (err) {
      return {
        available: false,
        status: 'unavailable',
        data: {
          status: 'unavailable',
          model_version: 'unavailable',
          modelVersion: 'unavailable',
          algorithm: 'Calibrated Random Forest',
          metrics: { rocAuc: 'unavailable', prAuc: 'unavailable' },
          synthetic_data: true,
          disclaimer: 'Prediction unavailable. ML service currently offline.',
        },
      };
    }
  }
}

module.exports = MLClient;
