const { AppError } = require('../middleware/errorMiddleware');

const UPI_ID_REGEX = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z0-9]{2,64}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function assertPositiveInt(value, fieldName) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return num;
}

function assertPositiveMoney(value, fieldName) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new AppError(`${fieldName} must be a positive amount`, 400);
  }
  // Round to 2 decimal places safely
  return Math.round(num * 100) / 100;
}

function validateUpiId(upiId) {
  if (typeof upiId !== 'string') {
    throw new AppError('UPI ID must be a string', 400);
  }
  const trimmed = upiId.trim();
  if (!UPI_ID_REGEX.test(trimmed)) {
    throw new AppError('Invalid UPI ID format (expected e.g. name@bank)', 400);
  }
  return trimmed;
}

function validateEmail(email) {
  if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
    throw new AppError('Valid email address is required', 400);
  }
  return email.trim().toLowerCase();
}

function requireNonEmptyString(value, fieldName, maxLen = 500) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(`${fieldName} is required`, 400);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLen) {
    throw new AppError(`${fieldName} must not exceed ${maxLen} characters`, 400);
  }
  return trimmed;
}

module.exports = {
  UPI_ID_REGEX,
  assertPositiveInt,
  assertPositiveMoney,
  validateUpiId,
  validateEmail,
  requireNonEmptyString
};
