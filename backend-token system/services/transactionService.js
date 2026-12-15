const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../config/database');
const { PAYMENT_METHODS, JPVM_TX_TYPES, TRANSACTION_STATUS } = require('../config/paymentConfig');
const { AppError } = require('../middleware/errorMiddleware');
const {
  calculateTokensFromInr,
  canReleaseLockedTokens,
  canCancelJpvmTransaction,
  recordTransactionLog
} = require('../utils/transactionUtils');
const { ensureWalletExists } = require('./walletService');

/**
 * Locks JPVM tokens from buyer's available_balance into locked_balance for an order or booking.
 * Must be called inside an active DB transaction (conn).
 */
async function lockJpvmTokens({
  conn,
  buyerId,
  payeeId,
  orderId = null,
  bookingId = null,
  amountInr,
  idempotencyKey = null,
  notes = null,
  ipAddress = null
}) {
  if (buyerId === payeeId) {
    throw new AppError('Buyer and seller/tutor cannot be the same user', 400);
  }

  const tokenAmount = calculateTokensFromInr(amountInr);
  const key = idempotencyKey || `lock_${orderId ? `ord_${orderId}` : `bkg_${bookingId}`}_${uuidv4()}`;

  // Idempotency check to prevent duplicate token deductions
  const [existingTx] = await conn.execute(
    `SELECT * FROM jpvm_transactions WHERE idempotency_key = ? LIMIT 1`,
    [key]
  );

  if (existingTx.length > 0) {
    return {
      transaction: existingTx[0],
      idempotentReplay: true
    };
  }

  await ensureWalletExists(conn, buyerId);
  await ensureWalletExists(conn, payeeId);

  // Lock buyer wallet row FOR UPDATE
  const [walletRows] = await conn.execute(
    `SELECT wallet_id, available_balance, locked_balance
     FROM jpvm_wallets
     WHERE user_id = ? FOR UPDATE`,
    [buyerId]
  );

  const buyerWallet = walletRows[0];
  if (Number(buyerWallet.available_balance) < tokenAmount) {
    throw new AppError(
      `Insufficient JPVM balance. Required: ${tokenAmount} JPVM, Available: ${buyerWallet.available_balance} JPVM`,
      400,
      'INSUFFICIENT_JPVM_BALANCE'
    );
  }

  // Atomically move tokens from available_balance to locked_balance
  await conn.execute(
    `UPDATE jpvm_wallets
     SET available_balance = available_balance - ?,
         locked_balance = locked_balance + ?
     WHERE user_id = ?`,
    [tokenAmount, tokenAmount, buyerId]
  );

  const [txRes] = await conn.execute(
    `INSERT INTO jpvm_transactions
      (sender_id, receiver_id, transaction_type, token_amount, transaction_status, order_id, booking_id, idempotency_key, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      buyerId,
      payeeId,
      JPVM_TX_TYPES.LOCK,
      tokenAmount,
      TRANSACTION_STATUS.AWAITING_DELIVERY,
      orderId,
      bookingId,
      key,
      notes || `Locked ${tokenAmount} JPVM pending buyer confirmation`
    ]
  );

  const transactionId = txRes.insertId;
  const paymentReference = `SWPX-JPVM-${uuidv4().replace(/-/g, '').slice(0, 14).toUpperCase()}`;

  await conn.execute(
    `INSERT INTO payment_records
      (user_id, payee_id, order_id, booking_id, payment_method, payment_amount, token_amount, payment_reference, payment_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      buyerId,
      payeeId,
      orderId,
      bookingId,
      PAYMENT_METHODS.JPVM,
      amountInr,
      tokenAmount,
      paymentReference,
      TRANSACTION_STATUS.AWAITING_DELIVERY
    ]
  );

  await recordTransactionLog(conn, {
    userId: buyerId,
    actorId: buyerId,
    actionType: 'JPVM_TOKENS_LOCKED',
    entityType: 'jpvm_transactions',
    entityId: transactionId,
    amountTokens: tokenAmount,
    amountInr,
    details: { payeeId, orderId, bookingId, paymentReference },
    ipAddress
  });

  const [txRows] = await conn.execute(
    `SELECT * FROM jpvm_transactions WHERE transaction_id = ?`,
    [transactionId]
  );

  return {
    transaction: txRows[0],
    paymentReference,
    idempotentReplay: false
  };
}

/**
 * Seller/tutor marks product delivered or tutoring session delivered (awaiting buyer confirmation).
 */
async function markAwaitingBuyerConfirmation({ actorId, transactionId, ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );

    if (!rows.length) {
      throw new AppError('Transaction not found', 404);
    }
    const tx = rows[0];

    if (tx.receiver_id !== actorId) {
      throw new AppError('Forbidden: only the seller/tutor can mark delivery/completion', 403);
    }
    if (tx.transaction_status !== TRANSACTION_STATUS.AWAITING_DELIVERY) {
      throw new AppError(`Cannot mark awaiting confirmation from status ${tx.transaction_status}`, 400);
    }

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = ? WHERE transaction_id = ?`,
      [TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION, transactionId]
    );

    if (tx.order_id) {
      await conn.execute(
        `UPDATE orders SET order_status = ? WHERE order_id = ?`,
        [TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION, tx.order_id]
      );
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE order_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION, tx.order_id]
      );
    }
    if (tx.booking_id) {
      await conn.execute(
        `UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`,
        [TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION, tx.booking_id]
      );
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE booking_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION, tx.booking_id]
      );
    }

    await recordTransactionLog(conn, {
      userId: tx.receiver_id,
      actorId,
      actionType: 'JPVM_MARKED_AWAITING_BUYER_CONFIRMATION',
      entityType: 'jpvm_transactions',
      entityId: transactionId,
      amountTokens: tx.token_amount,
      ipAddress
    });

    return {
      transactionId,
      transactionStatus: TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION
    };
  });
}

/**
 * Buyer confirms product receipt or tutoring completion.
 * Releases locked JPVM tokens to the seller/tutor's available_balance atomically.
 */
async function confirmAndReleaseTokens({ buyerId, transactionId, ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );

    if (!txRows.length) {
      throw new AppError('JPVM transaction not found', 404);
    }

    const tx = txRows[0];

    if (tx.sender_id !== buyerId) {
      throw new AppError('Forbidden: only the buyer can confirm receipt and release tokens', 403);
    }
    if (tx.transaction_type !== JPVM_TX_TYPES.LOCK) {
      throw new AppError('Only locked escrow transactions can be released', 400);
    }
    if (tx.transaction_status === TRANSACTION_STATUS.DISPUTED) {
      throw new AppError('Token release is disabled while transaction is DISPUTED', 400, 'TRANSACTION_DISPUTED');
    }
    if (tx.transaction_status === TRANSACTION_STATUS.COMPLETED) {
      throw new AppError('Tokens have already been released for this transaction', 409, 'DUPLICATE_RELEASE');
    }
    if (!canReleaseLockedTokens(tx.transaction_status)) {
      throw new AppError(`Transaction cannot be confirmed in status ${tx.transaction_status}`, 400);
    }

    // Lock both wallets in deterministic user_id order to prevent deadlocks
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

    const [buyerWalletRows] = await conn.execute(
      `SELECT locked_balance FROM jpvm_wallets WHERE user_id = ?`,
      [tx.sender_id]
    );
    if (Number(buyerWalletRows[0].locked_balance) < Number(tx.token_amount)) {
      throw new AppError('Locked balance integrity error', 500);
    }

    // Deduct from buyer's locked_balance and credit seller/tutor's available_balance
    await conn.execute(
      `UPDATE jpvm_wallets SET locked_balance = locked_balance - ? WHERE user_id = ?`,
      [tx.token_amount, tx.sender_id]
    );
    await conn.execute(
      `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE user_id = ?`,
      [tx.token_amount, tx.receiver_id]
    );

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = ? WHERE transaction_id = ?`,
      [TRANSACTION_STATUS.COMPLETED, transactionId]
    );

    if (tx.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [TRANSACTION_STATUS.COMPLETED, tx.order_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE order_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.COMPLETED, tx.order_id]
      );
    }
    if (tx.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [TRANSACTION_STATUS.COMPLETED, tx.booking_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE booking_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.COMPLETED, tx.booking_id]
      );
    }

    await recordTransactionLog(conn, {
      userId: tx.receiver_id,
      actorId: buyerId,
      actionType: 'JPVM_TOKENS_RELEASED',
      entityType: 'jpvm_transactions',
      entityId: transactionId,
      amountTokens: tx.token_amount,
      details: { senderId: tx.sender_id, receiverId: tx.receiver_id, orderId: tx.order_id, bookingId: tx.booking_id },
      ipAddress
    });

    return {
      transactionId,
      transactionStatus: TRANSACTION_STATUS.COMPLETED,
      releasedTokens: Number(tx.token_amount),
      receiverId: tx.receiver_id
    };
  });
}

/**
 * Cancels a pending JPVM transaction and refunds locked tokens back to the buyer.
 * Never allows cancelling a completed or disputed transaction.
 */
async function cancelJpvmTransaction({ actorId, actorRole, transactionId, reason = 'Cancelled by participant', ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );

    if (!txRows.length) {
      throw new AppError('Transaction not found', 404);
    }
    const tx = txRows[0];

    const isParticipant = tx.sender_id === actorId || tx.receiver_id === actorId;
    if (actorRole !== 'admin' && !isParticipant) {
      throw new AppError('Forbidden: you are not authorized to cancel this transaction', 403);
    }

    if (tx.transaction_status === TRANSACTION_STATUS.COMPLETED) {
      throw new AppError('Completed transactions cannot be cancelled', 400, 'CANNOT_CANCEL_COMPLETED');
    }
    if (tx.transaction_status === TRANSACTION_STATUS.DISPUTED) {
      throw new AppError('Disputed transactions must be resolved by an administrator', 400, 'TRANSACTION_DISPUTED');
    }
    if (!canCancelJpvmTransaction(tx.transaction_status)) {
      throw new AppError(`Cannot cancel transaction in status ${tx.transaction_status}`, 400);
    }

    await conn.execute(
      `SELECT wallet_id, locked_balance FROM jpvm_wallets WHERE user_id = ? FOR UPDATE`,
      [tx.sender_id]
    );

    // Return locked tokens to buyer's available balance
    await conn.execute(
      `UPDATE jpvm_wallets
       SET locked_balance = locked_balance - ?,
           available_balance = available_balance + ?
       WHERE user_id = ?`,
      [tx.token_amount, tx.token_amount, tx.sender_id]
    );

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = ?, notes = ? WHERE transaction_id = ?`,
      [TRANSACTION_STATUS.REFUNDED, reason, transactionId]
    );

    if (tx.order_id) {
      const [orderRows] = await conn.execute(
        `SELECT product_id, quantity FROM orders WHERE order_id = ? FOR UPDATE`,
        [tx.order_id]
      );
      if (orderRows.length > 0) {
        await conn.execute(
          `UPDATE products SET stock = stock + ? WHERE product_id = ?`,
          [orderRows[0].quantity, orderRows[0].product_id]
        );
      }
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [TRANSACTION_STATUS.CANCELLED, tx.order_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE order_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.REFUNDED, tx.order_id]
      );
    }
    if (tx.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [TRANSACTION_STATUS.CANCELLED, tx.booking_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE booking_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.REFUNDED, tx.booking_id]
      );
    }

    await recordTransactionLog(conn, {
      userId: tx.sender_id,
      actorId,
      actionType: 'JPVM_TRANSACTION_CANCELLED_REFUNDED',
      entityType: 'jpvm_transactions',
      entityId: transactionId,
      amountTokens: tx.token_amount,
      details: { reason },
      ipAddress
    });

    return {
      transactionId,
      transactionStatus: TRANSACTION_STATUS.REFUNDED,
      refundedTokens: Number(tx.token_amount)
    };
  });
}

async function getTransactionById({ userId, userRole, transactionId }) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT t.*, s.name AS sender_name, r.name AS receiver_name,
            p.title AS product_title, ts.subject AS tutoring_subject
     FROM jpvm_transactions t
     LEFT JOIN users s ON s.user_id = t.sender_id
     LEFT JOIN users r ON r.user_id = t.receiver_id
     LEFT JOIN orders o ON o.order_id = t.order_id
     LEFT JOIN products p ON p.product_id = o.product_id
     LEFT JOIN tutoring_bookings tb ON tb.booking_id = t.booking_id
     LEFT JOIN tutoring_sessions ts ON ts.session_id = tb.session_id
     WHERE t.transaction_id = ?`,
    [transactionId]
  );

  if (!rows.length) {
    throw new AppError('Transaction not found', 404);
  }
  const tx = rows[0];
  if (userRole !== 'admin' && tx.sender_id !== userId && tx.receiver_id !== userId) {
    throw new AppError('Forbidden: access denied to this transaction', 403);
  }
  return tx;
}

/**
 * Admin-authorized release of locked JPVM tokens to seller/tutor with audit logging.
 */
async function adminReleaseLockedTokens({ adminId, transactionId, reason = 'Admin authorized release', ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );

    if (!txRows.length) {
      throw new AppError('JPVM transaction not found', 404);
    }

    const tx = txRows[0];
    if (tx.transaction_type !== JPVM_TX_TYPES.LOCK) {
      throw new AppError('Only locked escrow transactions can be released', 400);
    }
    if (tx.transaction_status === TRANSACTION_STATUS.COMPLETED) {
      throw new AppError('Tokens have already been released for this transaction', 409, 'DUPLICATE_RELEASE');
    }
    if (tx.transaction_status === TRANSACTION_STATUS.DISPUTED) {
      throw new AppError('Disputed transactions must be resolved via dispute resolution', 400, 'TRANSACTION_DISPUTED');
    }
    if (!canReleaseLockedTokens(tx.transaction_status)) {
      throw new AppError(`Transaction cannot be released in status ${tx.transaction_status}`, 400);
    }

    const firstId = Math.min(tx.sender_id, tx.receiver_id);
    const secondId = Math.max(tx.sender_id, tx.receiver_id);
    await conn.execute(
      `SELECT wallet_id FROM jpvm_wallets WHERE user_id IN (?, ?) ORDER BY user_id ASC FOR UPDATE`,
      [firstId, secondId]
    );

    await conn.execute(
      `UPDATE jpvm_wallets SET locked_balance = locked_balance - ? WHERE user_id = ?`,
      [tx.token_amount, tx.sender_id]
    );
    await conn.execute(
      `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE user_id = ?`,
      [tx.token_amount, tx.receiver_id]
    );

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = ? WHERE transaction_id = ?`,
      [TRANSACTION_STATUS.COMPLETED, transactionId]
    );

    if (tx.order_id) {
      await conn.execute(`UPDATE orders SET order_status = ? WHERE order_id = ?`, [TRANSACTION_STATUS.COMPLETED, tx.order_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE order_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.COMPLETED, tx.order_id]
      );
    }
    if (tx.booking_id) {
      await conn.execute(`UPDATE tutoring_bookings SET booking_status = ? WHERE booking_id = ?`, [TRANSACTION_STATUS.COMPLETED, tx.booking_id]);
      await conn.execute(
        `UPDATE payment_records SET payment_status = ? WHERE booking_id = ? AND payment_method = 'JPVM'`,
        [TRANSACTION_STATUS.COMPLETED, tx.booking_id]
      );
    }

    await recordTransactionLog(conn, {
      userId: tx.receiver_id,
      actorId: adminId,
      actionType: 'ADMIN_JPVM_TOKENS_RELEASED',
      entityType: 'jpvm_transactions',
      entityId: transactionId,
      amountTokens: tx.token_amount,
      details: { reason, senderId: tx.sender_id, receiverId: tx.receiver_id },
      ipAddress
    });

    return {
      transactionId,
      transactionStatus: TRANSACTION_STATUS.COMPLETED,
      releasedTokens: Number(tx.token_amount),
      receiverId: tx.receiver_id
    };
  });
}

module.exports = {
  lockJpvmTokens,
  markAwaitingBuyerConfirmation,
  confirmAndReleaseTokens,
  cancelJpvmTransaction,
  getTransactionById,
  adminReleaseLockedTokens
};
