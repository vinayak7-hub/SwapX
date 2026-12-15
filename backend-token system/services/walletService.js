const { getPool } = require('../config/database');
const { getPaymentConfig } = require('../config/paymentConfig');
const { AppError } = require('../middleware/errorMiddleware');

/**
 * Ensures a JPVM wallet row exists for the given user inside a DB connection.
 */
async function ensureWalletExists(conn, userId) {
  await conn.execute(
    `INSERT IGNORE INTO jpvm_wallets (user_id, available_balance, locked_balance)
     VALUES (?, 0, 0)`,
    [userId]
  );
}

/**
 * Returns available and locked JPVM balances for a user.
 */
async function getWalletBalance(userId) {
  const pool = getPool();
  await ensureWalletExists(pool, userId);

  const [rows] = await pool.execute(
    `SELECT wallet_id, user_id, available_balance, locked_balance, created_at, updated_at
     FROM jpvm_wallets
     WHERE user_id = ?`,
    [userId]
  );

  if (!rows.length) {
    throw new AppError('Wallet not found', 404);
  }

  return rows[0];
}

/**
 * Returns full wallet dashboard summary including aggregated stats.
 */
async function getWalletSummary(userId) {
  const pool = getPool();
  const wallet = await getWalletBalance(userId);
  const { jpvm } = getPaymentConfig();

  const [purchasedRows] = await pool.execute(
    `SELECT COALESCE(SUM(token_amount), 0) AS total_purchased
     FROM jpvm_purchases
     WHERE user_id = ? AND payment_status = 'VERIFIED'`,
    [userId]
  );

  const [receivedRows] = await pool.execute(
    `SELECT COALESCE(SUM(token_amount), 0) AS total_received
     FROM jpvm_transactions
     WHERE receiver_id = ?
       AND transaction_status = 'COMPLETED'
       AND transaction_type IN ('LOCK', 'RELEASE', 'TRANSFER')`,
    [userId]
  );

  const [spentRows] = await pool.execute(
    `SELECT COALESCE(SUM(token_amount), 0) AS total_spent
     FROM jpvm_transactions
     WHERE sender_id = ?
       AND transaction_status IN ('AWAITING_DELIVERY', 'AWAITING_BUYER_CONFIRMATION', 'COMPLETED', 'DISPUTED')
       AND transaction_type IN ('LOCK', 'TRANSFER')`,
    [userId]
  );

  return {
    walletId: wallet.wallet_id,
    userId: wallet.user_id,
    availableBalance: Number(wallet.available_balance),
    lockedBalance: Number(wallet.locked_balance),
    totalPurchased: Number(purchasedRows[0].total_purchased || 0),
    totalReceived: Number(receivedRows[0].total_received || 0),
    totalSpent: Number(spentRows[0].total_spent || 0),
    conversionRate: jpvm.tokensPerInr,
    updatedAt: wallet.updated_at
  };
}

/**
 * Returns filtered JPVM transaction history for a user.
 * Filters: all, purchased, sent, received, locked, released, refunded
 */
async function getWalletTransactions(userId, filter = 'all') {
  const pool = getPool();
  let whereClause = '(t.sender_id = ? OR t.receiver_id = ?)';
  const params = [userId, userId];

  switch (filter) {
    case 'purchased':
      whereClause = 't.receiver_id = ? AND t.transaction_type = "PURCHASE"';
      params.length = 0;
      params.push(userId);
      break;
    case 'sent':
      whereClause = 't.sender_id = ? AND t.transaction_type IN ("LOCK", "TRANSFER")';
      params.length = 0;
      params.push(userId);
      break;
    case 'received':
      whereClause = 't.receiver_id = ? AND t.transaction_status = "COMPLETED" AND t.transaction_type IN ("LOCK", "RELEASE", "TRANSFER")';
      params.length = 0;
      params.push(userId);
      break;
    case 'locked':
      whereClause = '(t.sender_id = ? OR t.receiver_id = ?) AND t.transaction_status IN ("AWAITING_DELIVERY", "AWAITING_BUYER_CONFIRMATION", "DISPUTED")';
      break;
    case 'released':
      whereClause = '(t.sender_id = ? OR t.receiver_id = ?) AND t.transaction_status = "COMPLETED" AND t.transaction_type IN ("LOCK", "RELEASE")';
      break;
    case 'refunded':
      whereClause = '(t.sender_id = ? OR t.receiver_id = ?) AND t.transaction_status = "REFUNDED"';
      break;
    case 'all':
    default:
      break;
  }

  const [rows] = await pool.execute(
    `SELECT
       t.transaction_id,
       t.sender_id,
       s.name AS sender_name,
       t.receiver_id,
       r.name AS receiver_name,
       t.transaction_type,
       t.token_amount,
       t.transaction_status,
       t.order_id,
       t.booking_id,
       t.notes,
       t.created_at,
       t.updated_at,
       p.title AS product_title,
       ts.subject AS tutoring_subject
     FROM jpvm_transactions t
     LEFT JOIN users s ON s.user_id = t.sender_id
     LEFT JOIN users r ON r.user_id = t.receiver_id
     LEFT JOIN orders o ON o.order_id = t.order_id
     LEFT JOIN products p ON p.product_id = o.product_id
     LEFT JOIN tutoring_bookings tb ON tb.booking_id = t.booking_id
     LEFT JOIN tutoring_sessions ts ON ts.session_id = tb.session_id
     WHERE ${whereClause}
     ORDER BY t.created_at DESC, t.transaction_id DESC`,
    params
  );

  return rows;
}

/**
 * Admin: returns all users and their JPVM wallet balances.
 */
async function getAllWalletsAdmin() {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT
       u.user_id,
       u.name,
       u.email,
       u.role,
       u.usn,
       COALESCE(w.wallet_id, 0) AS wallet_id,
       COALESCE(w.available_balance, 0) AS available_balance,
       COALESCE(w.locked_balance, 0) AS locked_balance,
       w.updated_at
     FROM users u
     LEFT JOIN jpvm_wallets w ON w.user_id = u.user_id
     ORDER BY u.user_id ASC`
  );
  return rows;
}

module.exports = {
  ensureWalletExists,
  getWalletBalance,
  getWalletSummary,
  getWalletTransactions,
  getAllWalletsAdmin
};
