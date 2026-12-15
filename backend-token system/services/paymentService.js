const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../config/database');
const { getPaymentConfig, PAYMENT_METHODS, TRANSACTION_STATUS } = require('../config/paymentConfig');
const { AppError } = require('../middleware/errorMiddleware');
const { validateUpiId, requireNonEmptyString, assertPositiveMoney } = require('../utils/validationUtils');
const { recordTransactionLog } = require('../utils/transactionUtils');
const { generateUpiQrDataUrl } = require('./qrService');

/**
 * Registers or updates a seller/tutor's UPI ID and returns an auto-generated QR code.
 */
async function upsertUserUpiDetails({ userId, upiId, payeeName, ipAddress = null }) {
  const validUpi = validateUpiId(upiId);
  const validName = requireNonEmptyString(payeeName, 'payeeName', 120);

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT payment_detail_id FROM user_payment_details WHERE user_id = ? FOR UPDATE`,
      [userId]
    );

    if (existing.length > 0) {
      await conn.execute(
        `UPDATE user_payment_details SET upi_id = ?, payee_name = ? WHERE user_id = ?`,
        [validUpi, validName, userId]
      );
    } else {
      await conn.execute(
        `INSERT INTO user_payment_details (user_id, upi_id, payee_name) VALUES (?, ?, ?)`,
        [userId, validUpi, validName]
      );
    }

    await recordTransactionLog(conn, {
      userId,
      actorId: userId,
      actionType: 'UPI_DETAILS_SAVED',
      entityType: 'user_payment_details',
      entityId: userId,
      details: { upiId: validUpi, payeeName: validName },
      ipAddress
    });

    const [rows] = await conn.execute(
      `SELECT payment_detail_id, user_id, upi_id, payee_name, created_at, updated_at
       FROM user_payment_details WHERE user_id = ?`,
      [userId]
    );

    const qr = await generateUpiQrDataUrl({
      upiId: rows[0].upi_id,
      payeeName: rows[0].payee_name,
      note: 'SwapX Direct UPI'
    });

    return {
      ...rows[0],
      ...qr
    };
  });
}

/**
 * Retrieves a user's registered UPI details and preview QR code.
 */
async function getUserUpiDetails(userId) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT payment_detail_id, user_id, upi_id, payee_name, created_at, updated_at
     FROM user_payment_details WHERE user_id = ?`,
    [userId]
  );

  if (!rows.length) {
    return null;
  }

  const qr = await generateUpiQrDataUrl({
    upiId: rows[0].upi_id,
    payeeName: rows[0].payee_name,
    note: 'SwapX Direct UPI'
  });

  return {
    ...rows[0],
    ...qr
  };
}

/**
 * Generates a direct-payment UPI QR and creates a tracking payment_record.
 * Normal UPI payments go directly to the seller/tutor; SwapX does NOT hold money in escrow.
 */
async function initiateDirectUpiPayment({
  conn,
  buyerId,
  payeeId,
  orderId = null,
  bookingId = null,
  amountInr,
  note = 'SwapX Order',
  ipAddress = null
}) {
  const validAmount = assertPositiveMoney(amountInr, 'amountInr');

  const [payeeUpiRows] = await conn.execute(
    `SELECT upi_id, payee_name FROM user_payment_details WHERE user_id = ?`,
    [payeeId]
  );

  if (!payeeUpiRows.length) {
    throw new AppError('Seller/Tutor has not registered a UPI ID yet', 400, 'PAYEE_UPI_NOT_FOUND');
  }

  const { upi_id: upiId, payee_name: payeeName } = payeeUpiRows[0];
  const paymentReference = `SWPX-UPI-${uuidv4().replace(/-/g, '').slice(0, 14).toUpperCase()}`;

  const { upiUri, qrDataUrl } = await generateUpiQrDataUrl({
    upiId,
    payeeName,
    amountInr: validAmount,
    transactionRef: paymentReference,
    note
  });

  const [insertRes] = await conn.execute(
    `INSERT INTO payment_records
      (user_id, payee_id, order_id, booking_id, payment_method, payment_amount, payment_reference, upi_id, upi_uri, payment_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      buyerId,
      payeeId,
      orderId,
      bookingId,
      PAYMENT_METHODS.UPI,
      validAmount,
      paymentReference,
      upiId,
      upiUri,
      TRANSACTION_STATUS.PAYMENT_PENDING
    ]
  );

  await recordTransactionLog(conn, {
    userId: buyerId,
    actorId: buyerId,
    actionType: 'UPI_PAYMENT_INITIATED',
    entityType: 'payment_records',
    entityId: insertRes.insertId,
    amountInr: validAmount,
    details: { paymentReference, payeeId, upiId, orderId, bookingId },
    ipAddress
  });

  return {
    paymentId: insertRes.insertId,
    paymentMethod: PAYMENT_METHODS.UPI,
    paymentAmount: validAmount,
    paymentReference,
    upiId,
    payeeName,
    upiUri,
    qrDataUrl,
    paymentStatus: TRANSACTION_STATUS.PAYMENT_PENDING,
    escrowHeld: false,
    verificationNote: 'Direct UPI payment. Money goes directly to seller/tutor. QR generation does not confirm payment.'
  };
}

/**
 * Buyer submits UPI reference/UTR after paying via QR.
 * Marks status as PAYMENT_VERIFICATION_PENDING unless an automatic UPI verification provider confirms it.
 */
async function markUpiPaymentSubmitted({ userId, paymentId, providerReference = null, ipAddress = null }) {
  const { upiVerification } = getPaymentConfig();

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM payment_records WHERE payment_id = ? AND payment_method = 'UPI' FOR UPDATE`,
      [paymentId]
    );

    if (!rows.length) {
      throw new AppError('UPI payment record not found', 404);
    }

    const record = rows[0];
    if (record.user_id !== userId) {
      throw new AppError('Forbidden: only the buyer can update this payment', 403);
    }

    if (
      record.payment_status === TRANSACTION_STATUS.COMPLETED ||
      record.payment_status === TRANSACTION_STATUS.PAYMENT_COMPLETED ||
      record.payment_status === TRANSACTION_STATUS.CANCELLED
    ) {
      throw new AppError(`Cannot submit reference when payment is ${record.payment_status}`, 400);
    }

    const ref = providerReference ? requireNonEmptyString(providerReference, 'providerReference', 128) : record.provider_reference;

    // Never falsely mark as PAYMENT_COMPLETED without provider verification
    const nextStatus = TRANSACTION_STATUS.PAYMENT_VERIFICATION_PENDING;

    await conn.execute(
      `UPDATE payment_records
       SET payment_status = ?, provider_reference = ?
       WHERE payment_id = ?`,
      [nextStatus, ref, paymentId]
    );

    if (record.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [nextStatus, record.order_id]);
    }
    if (record.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [nextStatus, record.booking_id]);
    }

    await recordTransactionLog(conn, {
      userId,
      actorId: userId,
      actionType: 'UPI_PAYMENT_MARKED_AWAITING_VERIFICATION',
      entityType: 'payment_records',
      entityId: paymentId,
      amountInr: record.payment_amount,
      details: { providerReference: ref, autoProviderConfigured: upiVerification.isConfigured() },
      ipAddress
    });

    return {
      paymentId,
      paymentStatus: nextStatus,
      providerReference: ref,
      autoVerificationConfigured: upiVerification.isConfigured()
    };
  });
}

/**
 * Verifies a UPI payment via configured PSP webhook/provider or payee confirmation.
 */
async function verifyUpiPayment({
  actorId = null,
  actorRole = null,
  paymentId,
  providerReference = null,
  webhookSignature = null,
  rawBody = null,
  ipAddress = null
}) {
  const { upiVerification } = getPaymentConfig();

  if (webhookSignature) {
    if (!upiVerification.webhookSecret) {
      throw new AppError('UPI verification webhook secret is not configured', 503);
    }
    const expected = crypto
      .createHmac('sha256', upiVerification.webhookSecret)
      .update(rawBody || '')
      .digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(String(webhookSignature), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new AppError('Invalid UPI verification webhook signature', 401);
    }
  }

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM payment_records WHERE payment_id = ? AND payment_method = 'UPI' FOR UPDATE`,
      [paymentId]
    );

    if (!rows.length) {
      throw new AppError('UPI payment record not found', 404);
    }

    const record = rows[0];

    // Only payee (seller/tutor), admin, or verified webhook can confirm UPI receipt
    if (!webhookSignature && actorRole !== 'admin' && record.payee_id !== actorId) {
      throw new AppError('Forbidden: only the payee, admin, or verification provider can verify UPI receipt', 403);
    }

    if (record.payment_status === TRANSACTION_STATUS.CANCELLED) {
      throw new AppError('Cannot verify a cancelled payment', 400);
    }
    if (record.payment_status === TRANSACTION_STATUS.COMPLETED) {
      throw new AppError('Payment is already completed', 400);
    }

    const nextStatus = TRANSACTION_STATUS.PAYMENT_COMPLETED;
    const ref = providerReference || record.provider_reference;

    await conn.execute(
      `UPDATE payment_records SET payment_status = ?, provider_reference = ? WHERE payment_id = ?`,
      [nextStatus, ref, paymentId]
    );

    if (record.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [nextStatus, record.order_id]);
    }
    if (record.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [nextStatus, record.booking_id]);
    }

    await recordTransactionLog(conn, {
      userId: record.user_id,
      actorId: actorId || record.payee_id,
      actionType: 'UPI_PAYMENT_VERIFIED',
      entityType: 'payment_records',
      entityId: paymentId,
      amountInr: record.payment_amount,
      details: { providerReference: ref, viaWebhook: Boolean(webhookSignature) },
      ipAddress
    });

    return {
      paymentId,
      paymentStatus: nextStatus,
      providerReference: ref
    };
  });
}

/**
 * Buyer confirms product receipt or tutoring completion for a UPI payment.
 */
async function confirmUpiOrderCompletion({ buyerId, paymentId, ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM payment_records WHERE payment_id = ? AND payment_method = 'UPI' FOR UPDATE`,
      [paymentId]
    );

    if (!rows.length) {
      throw new AppError('UPI payment record not found', 404);
    }
    const record = rows[0];
    if (record.user_id !== buyerId) {
      throw new AppError('Forbidden: only the buyer can confirm completion', 403);
    }

    if (record.payment_status === TRANSACTION_STATUS.CANCELLED) {
      throw new AppError('Cannot complete a cancelled payment', 400);
    }
    if (record.payment_status === TRANSACTION_STATUS.COMPLETED) {
      throw new AppError('Payment is already completed', 409);
    }

    await conn.execute(
      `UPDATE payment_records SET payment_status = ? WHERE payment_id = ?`,
      [TRANSACTION_STATUS.COMPLETED, paymentId]
    );

    if (record.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [TRANSACTION_STATUS.COMPLETED, record.order_id]);
    }
    if (record.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [TRANSACTION_STATUS.COMPLETED, record.booking_id]);
    }

    await recordTransactionLog(conn, {
      userId: buyerId,
      actorId: buyerId,
      actionType: 'UPI_ORDER_CONFIRMED_COMPLETED',
      entityType: 'payment_records',
      entityId: paymentId,
      amountInr: record.payment_amount,
      ipAddress
    });

    return {
      paymentId,
      paymentStatus: TRANSACTION_STATUS.COMPLETED
    };
  });
}

/**
 * Returns UPI payment history for a user (as buyer or payee).
 */
async function getUserUpiPayments(userId) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT pr.*, u_buyer.name AS buyer_name, u_payee.name AS payee_name,
            p.title AS product_title, ts.subject AS tutoring_subject
     FROM payment_records pr
     JOIN users u_buyer ON u_buyer.user_id = pr.user_id
     JOIN users u_payee ON u_payee.user_id = pr.payee_id
     LEFT JOIN orders o ON o.order_id = pr.order_id
     LEFT JOIN products p ON p.product_id = o.product_id
     LEFT JOIN tutoring_bookings tb ON tb.booking_id = pr.booking_id
     LEFT JOIN tutoring_sessions ts ON ts.session_id = tb.session_id
     WHERE pr.payment_method = 'UPI' AND (pr.user_id = ? OR pr.payee_id = ?)
     ORDER BY pr.created_at DESC, pr.payment_id DESC`,
    [userId, userId]
  );
  return rows;
}

module.exports = {
  upsertUserUpiDetails,
  getUserUpiDetails,
  initiateDirectUpiPayment,
  markUpiPaymentSubmitted,
  verifyUpiPayment,
  confirmUpiOrderCompletion,
  getUserUpiPayments
};
