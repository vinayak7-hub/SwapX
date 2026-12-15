const { getPaymentConfig, TRANSACTION_STATUS } = require('../config/paymentConfig');

/**
 * Converts real money (INR) to integer JPVM tokens using the configured rate.
 * Ensures exact integer token calculation on the server.
 */
function calculateTokensFromInr(inrAmount) {
  const { jpvm } = getPaymentConfig();
  const amount = Number(inrAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Invalid INR amount for token conversion');
  }
  return Math.round(amount * jpvm.tokensPerInr);
}

/**
 * Converts JPVM tokens to INR value.
 */
function calculateInrFromTokens(tokenAmount) {
  const { jpvm } = getPaymentConfig();
  const tokens = Number(tokenAmount);
  if (!Number.isInteger(tokens) || tokens <= 0) {
    throw new Error('Invalid token amount');
  }
  return Math.round((tokens / jpvm.tokensPerInr) * 100) / 100;
}

/**
 * Checks if a JPVM transaction status allows buyer confirmation (token release).
 */
function canReleaseLockedTokens(status) {
  return (
    status === TRANSACTION_STATUS.AWAITING_DELIVERY ||
    status === TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION
  );
}

/**
 * Checks if a JPVM transaction status allows cancellation/refund by participant.
 */
function canCancelJpvmTransaction(status) {
  return (
    status === TRANSACTION_STATUS.AWAITING_DELIVERY ||
    status === TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION
  );
}

/**
 * Records an immutable audit log entry inside the active DB connection/transaction.
 */
async function recordTransactionLog(conn, {
  userId = null,
  actorId = null,
  actionType,
  entityType,
  entityId = null,
  amountTokens = null,
  amountInr = null,
  details = null,
  ipAddress = null
}) {
  await conn.execute(
    `INSERT INTO transaction_logs
      (user_id, actor_id, action_type, entity_type, entity_id, amount_tokens, amount_inr, details, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      actorId,
      actionType,
      entityType,
      entityId ? String(entityId) : null,
      amountTokens,
      amountInr,
      details ? JSON.stringify(details) : null,
      ipAddress
    ]
  );
}

module.exports = {
  calculateTokensFromInr,
  calculateInrFromTokens,
  canReleaseLockedTokens,
  canCancelJpvmTransaction,
  recordTransactionLog
};
