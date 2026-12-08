import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import SecurityAlert from '../models/SecurityAlert.js';

const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_COOLDOWN_MS = 30 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 10;
const authCooldowns = new Map();
let lastCooldownCleanup = 0;

const getClientKey = (req) => {
  const ip = req.ip || req.socket?.remoteAddress;
  return ip ? ipKeyGenerator(ip) : 'unknown';
};

const respondWithAuthCooldown = (res, expiresAt) => {
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((expiresAt - Date.now()) / 1000)
  );
  res.setHeader('Retry-After', String(retryAfterSeconds));
  return res.status(429).json({
    success: false,
    message: 'Too many login attempts. Please wait before trying again.',
    retryAfterMinutes: Math.ceil(retryAfterSeconds / 60),
  });
};

export const authCooldown = (req, res, next) => {
  const now = Date.now();
  if (now - lastCooldownCleanup >= 60 * 1000) {
    for (const [key, expiresAt] of authCooldowns) {
      if (expiresAt <= now) authCooldowns.delete(key);
    }
    lastCooldownCleanup = now;
  }

  const expiresAt = authCooldowns.get(getClientKey(req));
  if (expiresAt && expiresAt > now) {
    return respondWithAuthCooldown(res, expiresAt);
  }

  return next();
};

/**
 * Limits each IP to 10 login attempts per 15 minutes, followed by a 30-minute cooldown.
 */
export const authLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  max: AUTH_MAX_ATTEMPTS,
  keyGenerator: getClientKey,
  standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  handler: (req, res) => {
    const expiresAt = Date.now() + AUTH_COOLDOWN_MS;
    authCooldowns.set(getClientKey(req), expiresAt);
    const ipAddress = req.ip || req.socket?.remoteAddress || 'unknown';
    void SecurityAlert.create({
      title: 'Repeated login attempts detected',
      category: 'Authentication Abuse',
      severity: 'High',
      score: null,
      description: `More than ${AUTH_MAX_ATTEMPTS} login attempts came from this IP within 15 minutes. A 30-minute cooldown was applied.`,
      target: '/api/auth/login',
      ipAddress,
      location: 'Unknown',
      recommendedAction:
        'Review the login activity and block the IP if the attempts are malicious.',
      status: 'Active Threat',
      detectedAt: new Date().toISOString(),
    }).catch((error) => {
      console.error(
        'Failed to save login rate-limit security alert:',
        error.message
      );
    });
    return respondWithAuthCooldown(res, expiresAt);
  },
});

/**
 * Register Limiter (Prevents automated bot spam account creation)
 * Limits each IP to 5 account creations per 1 hour
 */
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5, // Max 5 accounts per hour per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message:
      'Too many accounts created from this IP. Please try again after an hour.',
    retryAfterMinutes: 60,
  },
});

/**
 * Password Reset Limiter (Prevents OTP / email spam bombing)
 * Limits each IP to 5 requests per 1 hour
 */
export const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message:
      'Too many password reset requests. Please try again after an hour.',
    retryAfterMinutes: 60,
  },
});

/**
 * Global API Limiter
 * Limits each IP to 200 requests per 15 minutes
 */
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message:
      'Too many requests from this IP. Please slow down and try again shortly.',
  },
});

export default {
  authCooldown,
  authLimiter,
  registerLimiter,
  passwordResetLimiter,
  globalLimiter,
};
