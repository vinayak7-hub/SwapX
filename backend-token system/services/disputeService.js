const { getPool, withTransaction } = require('../config/database');
const { TRANSACTION_STATUS, DISPUTE_STATUS, JPVM_TX_TYPES } = require('../config/paymentConfig');
const { AppError } = require('../middleware/errorMiddleware');
const { requireNonEmptyString } = require('../utils/validationUtils');
const { canReleaseLockedTokens, recordTransactionLog } = require('../utils/transactionUtils');

/**
 * Buyer raises a dispute on an active locked JPVM transaction.
 * Freezes locked tokens and disables automatic release until admin resolution.
 */
async function createDispute({ userId, transactionId, reason, ipAddress = null }) {
  const validReason = requireNonEmptyString(reason, 'reason', 1000);

  return withTransaction(async (conn) => {
    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );

    if (!txRows.length) {
      throw new AppError('Transaction not found', 404);
    }

    const tx = txRows[0];
    if (tx.sender_id !== userId) {
      throw new AppError('Forbidden: only the buyer can raise a dispute on this transaction', 403);
    }
    if (tx.transaction_type !== JPVM_TX_TYPES.LOCK) {
      throw new AppError('Disputes can only be raised on locked JPVM escrow transactions', 400);
    }
    if (!canReleaseLockedTokens(tx.transaction_status)) {
      throw new AppError(`Cannot raise dispute for transaction in status ${tx.transaction_status}`, 400);
    }

    const [existing] = await conn.execute(
      `SELECT dispute_id FROM disputes WHERE transaction_id = ?`,
      [transactionId]
    );
    if (existing.length > 0) {
      throw new AppError('A dispute already exists for this transaction', 409);
    }

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = ? WHERE transaction_id = ?`,
      [TRANSACTION_STATUS.DISPUTED, transactionId]
    );

    if (tx.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [TRANSACTION_STATUS.DISPUTED, tx.order_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE order_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.DISPUTED, tx.order_id]
      );
    }
    if (tx.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [TRANSACTION_STATUS.DISPUTED, tx.booking_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE booking_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.DISPUTED, tx.booking_id]
      );
    }

    const [insertRes] = await conn.execute(
      `INSERT INTO disputes (transaction_id, raised_by, against_user_id, reason, dispute_status)
       VALUES (?, ?, ?, ?, ?)`,
      [transactionId, userId, tx.receiver_id, validReason, DISPUTE_STATUS.OPEN]
    );

    await recordTransactionLog(conn, {
      userId,
      actorId: userId,
      actionType: 'JPVM_DISPUTE_CREATED',
      entityType: 'disputes',
      entityId: insertRes.insertId,
      amountTokens: tx.token_amount,
      details: { transactionId, againstUserId: tx.receiver_id, reason: validReason },
      ipAddress
    });

    const [rows] = await conn.execute(`SELECT * FROM disputes WHERE dispute_id = ?`, [insertRes.insertId]);
    return rows[0];
  });
}

/**
 * Admin resolves a JPVM dispute by either releasing locked tokens to seller/tutor
 * or refunding locked tokens back to buyer.
 */
async function resolveDispute({ adminId, disputeId, decision, resolutionNote, ipAddress = null }) {
  const normalizedDecision = String(decision || '').toUpperCase();
  if (normalizedDecision !== 'RELEASE' && normalizedDecision !== 'REFUND') {
    throw new AppError('Decision must be either RELEASE or REFUND', 400);
  }
  const note = requireNonEmptyString(resolutionNote, 'resolutionNote', 1000);

  return withTransaction(async (conn) => {
    const [disputeRows] = await conn.execute(
      `SELECT * FROM disputes WHERE dispute_id = ? FOR UPDATE`,
      [disputeId]
    );

    if (!disputeRows.length) {
      throw new AppError('Dispute not found', 404);
    }
    const dispute = disputeRows[0];

    if (dispute.dispute_status !== DISPUTE_STATUS.OPEN && dispute.dispute_status !== DISPUTE_STATUS.UNDER_REVIEW) {
      throw new AppError('Dispute has already been resolved', 409);
    }

    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [dispute.transaction_id]
    );
    const tx = txRows[0];

    // Lock both wallets in deterministic order
    const firstId = Math.min(tx.sender_id, tx.receiver_id);
    const secondId = Math.max(tx.sender_id, tx.receiver_id);
    await conn.execute(
      `SELECT wallet_id, user_id, available_balance, locked_balance
       FROM jpvm_wallets
       WHERE user_id IN (?, ?)
       ORDER BY user_id ASC
       FOR UPDATE`,
      [firstId, secondId]
    );

    let nextTxStatus;
    let nextDisputeStatus;

    if (normalizedDecision === 'RELEASE') {
      await conn.execute(
        `UPDATE jpvm_wallets SET locked_balance = locked_balance - ? WHERE user_id = ?`,
        [tx.token_amount, tx.sender_id]
      );
      await conn.execute(
        `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE user_id = ?`,
        [tx.token_amount, tx.receiver_id]
      );
      nextTxStatus = TRANSACTION_STATUS.COMPLETED;
      nextDisputeStatus = DISPUTE_STATUS.RESOLVED_RELEASE;
    } else {
      await conn.execute(
        `UPDATE jpvm_wallets
         SET locked_balance = locked_balance - ?,
             available_balance = available_balance + ?
         WHERE user_id = ?`,
        [tx.token_amount, tx.token_amount, tx.sender_id]
      );
      nextTxStatus = TRANSACTION_STATUS.REFUNDED;
      nextDisputeStatus = DISPUTE_STATUS.RESOLVED_REFUND;
    }

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = ? WHERE transaction_id = ?`,
      [nextTxStatus, tx.transaction_id]
    );

    if (tx.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [nextTxStatus, tx.order_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE order_id = ? AND payment_method = 'JPVM'`,
        [nextTxStatus, tx.order_id]
      );
    }
    if (tx.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [nextTxStatus, tx.booking_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE booking_id = ? AND payment_method = 'JPVM'`,
        [nextTxStatus, tx.booking_id]
      );
    }

    await conn.execute(
      `UPDATE disputes
       SET dispute_status = ?, resolution = ?, resolved_by = ?, resolved_at = CURRENT_TIMESTAMP
       WHERE dispute_id = ?`,
      [nextDisputeStatus, note, adminId, disputeId]
    );

    await recordTransactionLog(conn, {
      userId: normalizedDecision === 'RELEASE' ? tx.receiver_id : tx.sender_id,
      actorId: adminId,
      actionType: 'ADMIN_DISPUTE_RESOLVED',
      entityType: 'disputes',
      entityId: disputeId,
      amountTokens: tx.token_amount,
      details: {
        transactionId: tx.transaction_id,
        decision: normalizedDecision,
        resolution: note,
        buyerId: tx.sender_id,
        payeeId: tx.receiver_id
      },
      ipAddress
    });

    const [updated] = await conn.execute(`SELECT * FROM disputes WHERE dispute_id = ?`, [disputeId]);
    return updated[0];
  });
}

async function getDisputesForUser(userId) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT d.*, t.token_amount, t.transaction_status, t.order_id, t.booking_id,
            u_buyer.name AS raised_by_name, u_against.name AS against_user_name,
            u_admin.name AS resolved_by_name
     FROM disputes d
     JOIN jpvm_transactions t ON t.transaction_id = d.transaction_id
     JOIN users u_buyer ON u_buyer.user_id = d.raised_by
     JOIN users u_against ON u_against.user_id = d.against_user_id
     LEFT JOIN users u_admin ON u_admin.user_id = d.resolved_by
     WHERE d.raised_by = ? OR d.against_user_id = ?
     ORDER BY d.created_at DESC, d.dispute_id DESC`,
    [userId, userId]
  );
  return rows;
}

async function getDisputeById({ userId, userRole, disputeId }) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT d.*, t.token_amount, t.transaction_status, t.order_id, t.booking_id,
            u_buyer.name AS raised_by_name, u_against.name AS against_user_name,
            u_admin.name AS resolved_by_name
     FROM disputes d
     JOIN jpvm_transactions t ON t.transaction_id = d.transaction_id
     JOIN users u_buyer ON u_buyer.user_id = d.raised_by
     JOIN users u_against ON u_against.user_id = d.against_user_id
     LEFT JOIN users u_admin ON u_admin.user_id = d.resolved_by
     WHERE d.dispute_id = ?`,
    [disputeId]
  );

  if (!rows.length) {
    throw new AppError('Dispute not found', 404);
  }
  const dispute = rows[0];
  if (userRole !== 'admin' && dispute.raised_by !== userId && dispute.against_user_id !== userId) {
    throw new AppError('Forbidden: access denied to this dispute', 403);
  }
  return dispute;
}

async function getAllDisputesAdmin() {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT d.*, t.token_amount, t.transaction_status, t.order_id, t.booking_id,
            u_buyer.name AS raised_by_name, u_against.name AS against_user_name,
            u_admin.name AS resolved_by_name
     FROM disputes d
     JOIN jpvm_transactions t ON t.transaction_id = d.transaction_id
     JOIN users u_buyer ON u_buyer.user_id = d.raised_by
     JOIN users u_against ON u_against.user_id = d.against_user_id
     LEFT JOIN users u_admin ON u_admin.user_id = d.resolved_by
     ORDER BY d.created_at DESC, d.dispute_id DESC`
  );
  return rows;
}

module.exports = {
  createDispute,
  resolveDispute,
  getDisputesForUser,
  getDisputeById,
  getAllDisputesAdmin
};
