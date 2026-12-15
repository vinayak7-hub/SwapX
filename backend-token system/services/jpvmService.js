const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../config/database');
const { getPaymentConfig, JPVM_TX_TYPES, TRANSACTION_STATUS } = require('../config/paymentConfig');
const { AppError } = require('../middleware/errorMiddleware');
const { assertPositiveInt, assertPositiveMoney, requireNonEmptyString } = require('../utils/validationUtils');
const { calculateTokensFromInr, recordTransactionLog } = require('../utils/transactionUtils');
const { ensureWalletExists } = require('./walletService');

/**
 * Verifies payment gateway HMAC-SHA256 signature using constant-time comparison.
 */
function verifyGatewaySignature({ gatewayOrderId, paymentGatewayReference, gatewaySignature }) {
  const { gateway } = getPaymentConfig();
  if (!gateway.isConfigured()) {
    throw new AppError(
      'Payment gateway credentials are not configured on the server. Set PAYMENT_GATEWAY_KEY_ID and PAYMENT_GATEWAY_KEY_SECRET.',
      503,
      'GATEWAY_NOT_CONFIGURED'
    );
  }

  if (!gatewaySignature || !paymentGatewayReference || !gatewayOrderId) {
    throw new AppError('Missing gatewayOrderId, paymentGatewayReference, or gatewaySignature', 400);
  }

  const expected = crypto
    .createHmac('sha256', gateway.keySecret)
    .update(`${gatewayOrderId}|${paymentGatewayReference}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(String(gatewaySignature), 'utf8');

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new AppError('Payment gateway signature verification failed', 400, 'INVALID_GATEWAY_SIGNATURE');
  }

  return true;
}

/**
 * Verifies payment gateway webhook signature.
 */
function verifyWebhookSignature(rawBody, signatureHeader) {
  const { gateway } = getPaymentConfig();
  if (!gateway.webhookSecret) {
    throw new AppError(
      'Payment gateway webhook secret is not configured on the server.',
      503,
      'WEBHOOK_NOT_CONFIGURED'
    );
  }
  if (!signatureHeader) {
    throw new AppError('Missing webhook signature header', 400);
  }

  const expected = crypto
    .createHmac('sha256', gateway.webhookSecret)
    .update(rawBody)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(String(signatureHeader), 'utf8');

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new AppError('Invalid webhook signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
  }
  return true;
}

/**
 * Step 1 of JPVM purchase: creates a server-side purchase order.
 * Does NOT credit tokens until server-side gateway verification succeeds.
 */
async function initiateTokenPurchase({ userId, moneyAmount, idempotencyKey, ipAddress = null }) {
  const amountInr = assertPositiveMoney(moneyAmount, 'moneyAmount');
  const { jpvm, gateway } = getPaymentConfig();

  if (amountInr < jpvm.minPurchaseInr || amountInr > jpvm.maxPurchaseInr) {
    throw new AppError(
      `Purchase amount must be between ₹${jpvm.minPurchaseInr} and ₹${jpvm.maxPurchaseInr}`,
      400
    );
  }

  const key = idempotencyKey
    ? requireNonEmptyString(idempotencyKey, 'idempotencyKey', 128)
    : `jpvm_pur_${userId}_${uuidv4()}`;

  const tokenAmount = calculateTokensFromInr(amountInr);
  const gatewayOrderId = `order_jpvm_${uuidv4().replace(/-/g, '').slice(0, 20)}`;

  return withTransaction(async (conn) => {
    await ensureWalletExists(conn, userId);

    // Idempotency check: return existing purchase if same key was already submitted
    const [existing] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE idempotency_key = ? LIMIT 1`,
      [key]
    );

    if (existing.length > 0) {
      if (existing[0].user_id !== userId) {
        throw new AppError('Idempotency key conflict', 409);
      }
      return {
        purchase: existing[0],
        idempotentReplay: true,
        gatewayConfigured: gateway.isConfigured(),
        gatewayProvider: gateway.provider,
        gatewayKeyId: gateway.isConfigured() ? gateway.keyId : null
      };
    }

    const [insertRes] = await conn.execute(
      `INSERT INTO jpvm_purchases
        (user_id, money_amount, token_amount, conversion_rate, gateway_order_id, idempotency_key, payment_status)
       VALUES (?, ?, ?, ?, ?, ?, 'CREATED')`,
      [userId, amountInr, tokenAmount, jpvm.tokensPerInr, gatewayOrderId, key]
    );

    const purchaseId = insertRes.insertId;

    await recordTransactionLog(conn, {
      userId,
      actorId: userId,
      actionType: 'JPVM_PURCHASE_INITIATED',
      entityType: 'jpvm_purchases',
      entityId: purchaseId,
      amountTokens: tokenAmount,
      amountInr,
      details: { gatewayOrderId, conversionRate: jpvm.tokensPerInr },
      ipAddress
    });

    const [rows] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE purchase_id = ?`,
      [purchaseId]
    );

    return {
      purchase: rows[0],
      idempotentReplay: false,
      gatewayConfigured: gateway.isConfigured(),
      gatewayProvider: gateway.provider,
      gatewayKeyId: gateway.isConfigured() ? gateway.keyId : null
    };
  });
}

/**
 * Step 2 of JPVM purchase: verifies gateway payment and atomically credits JPVM tokens.
 * Prevents duplicate credits via row locking, status checks, and unique payment_gateway_reference.
 */
async function verifyAndCreditPurchase({
  userId = null,
  gatewayOrderId,
  paymentGatewayReference,
  gatewaySignature = null,
  isWebhook = false,
  rawPayload = null,
  ipAddress = null
}) {
  if (!isWebhook) {
    verifyGatewaySignature({ gatewayOrderId, paymentGatewayReference, gatewaySignature });
  }

  return withTransaction(async (conn) => {
    const [purchases] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE gateway_order_id = ? FOR UPDATE`,
      [gatewayOrderId]
    );

    if (!purchases.length) {
      throw new AppError('Purchase order not found', 404);
    }

    const purchase = purchases[0];

    if (!isWebhook && purchase.user_id !== userId) {
      throw new AppError('Forbidden: purchase does not belong to current user', 403);
    }

    // Idempotency: if already verified, return without crediting again
    if (purchase.payment_status === 'VERIFIED') {
      return {
        alreadyVerified: true,
        purchase
      };
    }

    // Prevent reuse of an already-consumed gateway payment reference
    const [dupRef] = await conn.execute(
      `SELECT purchase_id FROM jpvm_purchases WHERE payment_gateway_reference = ? AND purchase_id <> ?`,
      [paymentGatewayReference, purchase.purchase_id]
    );
    if (dupRef.length > 0) {
      throw new AppError('Duplicate payment gateway reference detected', 409, 'DUPLICATE_PAYMENT_REF');
    }

    await ensureWalletExists(conn, purchase.user_id);

    // Lock wallet row
    await conn.execute(
      `SELECT wallet_id FROM jpvm_wallets WHERE user_id = ? FOR UPDATE`,
      [purchase.user_id]
    );

    await conn.execute(
      `UPDATE jpvm_purchases
       SET payment_status = 'VERIFIED',
           payment_gateway_reference = ?,
           gateway_payload = ?
       WHERE purchase_id = ?`,
      [
        paymentGatewayReference,
        rawPayload ? JSON.stringify(rawPayload) : null,
        purchase.purchase_id
      ]
    );

    await conn.execute(
      `UPDATE jpvm_wallets
       SET available_balance = available_balance + ?
       WHERE user_id = ?`,
      [purchase.token_amount, purchase.user_id]
    );

    await conn.execute(
      `INSERT INTO jpvm_transactions
        (sender_id, receiver_id, transaction_type, token_amount, transaction_status, idempotency_key, notes)
       VALUES (NULL, ?, ?, ?, ?, ?, ?)`,
      [
        purchase.user_id,
        JPVM_TX_TYPES.PURCHASE,
        purchase.token_amount,
        TRANSACTION_STATUS.COMPLETED,
        `pur_tx_${purchase.purchase_id}`,
        `Purchased ${purchase.token_amount} JPVM for ₹${purchase.money_amount}`
      ]
    );

    await recordTransactionLog(conn, {
      userId: purchase.user_id,
      actorId: userId || purchase.user_id,
      actionType: isWebhook ? 'JPVM_PURCHASE_WEBHOOK_VERIFIED' : 'JPVM_PURCHASE_VERIFIED',
      entityType: 'jpvm_purchases',
      entityId: purchase.purchase_id,
      amountTokens: purchase.token_amount,
      amountInr: purchase.money_amount,
      details: { gatewayOrderId, paymentGatewayReference },
      ipAddress
    });

    const [updated] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE purchase_id = ?`,
      [purchase.purchase_id]
    );

    return {
      alreadyVerified: false,
      purchase: updated[0]
    };
  });
}

async function getPurchaseHistory(userId) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT purchase_id, user_id, money_amount, token_amount, conversion_rate,
            gateway_order_id, payment_gateway_reference, payment_status, created_at, updated_at
     FROM jpvm_purchases
     WHERE user_id = ?
     ORDER BY created_at DESC, purchase_id DESC`,
    [userId]
  );
  return rows;
}

/**
 * Direct peer-to-peer JPVM token transfer between registered users.
 * Atomically deducts from sender's available_balance and credits receiver's available_balance.
 */
async function transferTokens({ senderId, receiverId, tokenAmount, idempotencyKey = null, notes = null, ipAddress = null }) {
  const validReceiverId = assertPositiveInt(receiverId, 'receiverId');
  const validTokens = assertPositiveInt(tokenAmount, 'tokenAmount');

  if (senderId === validReceiverId) {
    throw new AppError('Cannot transfer JPVM tokens to yourself', 400);
  }

  const key = idempotencyKey
    ? requireNonEmptyString(idempotencyKey, 'idempotencyKey', 128)
    : `xfer_${senderId}_${validReceiverId}_${uuidv4()}`;

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE idempotency_key = ? LIMIT 1`,
      [key]
    );
    if (existing.length > 0) {
      if (existing[0].sender_id !== senderId) {
        throw new AppError('Idempotency key conflict', 409);
      }
      return {
        transaction: existing[0],
        idempotentReplay: true
      };
    }

    const [receiverRows] = await conn.execute(
      `SELECT user_id FROM users WHERE user_id = ? AND is_active = 1`,
      [validReceiverId]
    );
    if (!receiverRows.length) {
      throw new AppError('Recipient user not found or inactive', 404);
    }

    await ensureWalletExists(conn, senderId);
    await ensureWalletExists(conn, validReceiverId);

    const firstId = Math.min(senderId, validReceiverId);
    const secondId = Math.max(senderId, validReceiverId);
    await conn.execute(
      `SELECT wallet_id FROM jpvm_wallets WHERE user_id IN (?, ?) ORDER BY user_id ASC FOR UPDATE`,
      [firstId, secondId]
    );

    const [senderWallet] = await conn.execute(
      `SELECT available_balance FROM jpvm_wallets WHERE user_id = ?`,
      [senderId]
    );
    if (Number(senderWallet[0].available_balance) < validTokens) {
      throw new AppError(
        `Insufficient JPVM balance. Required: ${validTokens} JPVM, Available: ${senderWallet[0].available_balance} JPVM`,
        400,
        'INSUFFICIENT_JPVM_BALANCE'
      );
    }

    await conn.execute(
      `UPDATE jpvm_wallets SET available_balance = available_balance - ? WHERE user_id = ?`,
      [validTokens, senderId]
    );
    await conn.execute(
      `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE user_id = ?`,
      [validTokens, validReceiverId]
    );

    const [txRes] = await conn.execute(
      `INSERT INTO jpvm_transactions
        (sender_id, receiver_id, transaction_type, token_amount, transaction_status, idempotency_key, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        senderId,
        validReceiverId,
        JPVM_TX_TYPES.TRANSFER,
        validTokens,
        TRANSACTION_STATUS.COMPLETED,
        key,
        notes ? requireNonEmptyString(notes, 'notes', 255) : `Transferred ${validTokens} JPVM`
      ]
    );

    await recordTransactionLog(conn, {
      userId: senderId,
      actorId: senderId,
      actionType: 'JPVM_TOKENS_TRANSFERRED',
      entityType: 'jpvm_transactions',
      entityId: txRes.insertId,
      amountTokens: validTokens,
      details: { senderId, receiverId: validReceiverId },
      ipAddress
    });

    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ?`,
      [txRes.insertId]
    );

    return {
      transaction: txRows[0],
      idempotentReplay: false
    };
  });
}

module.exports = {
  verifyGatewaySignature,
  verifyWebhookSignature,
  initiateTokenPurchase,
  verifyAndCreditPurchase,
  getPurchaseHistory,
  transferTokens
};
