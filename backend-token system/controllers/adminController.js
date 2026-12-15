const { getPool } = require('../config/database');
const walletService = require('../services/walletService');
const disputeService = require('../services/disputeService');
const transactionService = require('../services/transactionService');
const jpvmService = require('../services/jpvmService');
const paymentService = require('../services/paymentService');
const { assertPositiveInt } = require('../utils/validationUtils');

async function getAllWallets(req, res, next) {
  try {
    const wallets = await walletService.getAllWalletsAdmin();
    res.json({ success: true, data: wallets });
  } catch (err) {
    next(err);
  }
}

async function getAllTransactions(req, res, next) {
  try {
    const pool = getPool();
    const [jpvmTransactions] = await pool.execute(
      `SELECT t.*, s.name AS sender_name, r.name AS receiver_name
       FROM jpvm_transactions t
       LEFT JOIN users s ON s.user_id = t.sender_id
       LEFT JOIN users r ON r.user_id = t.receiver_id
       ORDER BY t.created_at DESC, t.transaction_id DESC`
    );

    const [upiPayments] = await pool.execute(
      `SELECT pr.*, ub.name AS buyer_name, up.name AS payee_name
       FROM payment_records pr
       JOIN users ub ON ub.user_id = pr.user_id
       JOIN users up ON up.user_id = pr.payee_id
       WHERE pr.payment_method = 'UPI'
       ORDER BY pr.created_at DESC, pr.payment_id DESC`
    );

    const [purchases] = await pool.execute(
      `SELECT jp.*, u.name AS user_name, u.email AS user_email
       FROM jpvm_purchases jp
       JOIN users u ON u.user_id = jp.user_id
       ORDER BY jp.created_at DESC, jp.purchase_id DESC`
    );

    res.json({
      success: true,
      data: { jpvmTransactions, upiPayments, purchases }
    });
  } catch (err) {
    next(err);
  }
}

async function getAllDisputes(req, res, next) {
  try {
    const disputes = await disputeService.getAllDisputesAdmin();
    res.json({ success: true, data: disputes });
  } catch (err) {
    next(err);
  }
}

async function resolveDispute(req, res, next) {
  try {
    const dispute = await disputeService.resolveDispute({
      adminId: req.user.userId,
      disputeId: assertPositiveInt(req.params.disputeId, 'disputeId'),
      decision: req.body.decision,
      resolutionNote: req.body.resolutionNote,
      ipAddress: req.ip
    });
    res.json({ success: true, data: dispute });
  } catch (err) {
    next(err);
  }
}

async function getAuditLogs(req, res, next) {
  try {
    const pool = getPool();
    const [logs] = await pool.execute(
      `SELECT l.*, u.name AS user_name, a.name AS actor_name
       FROM transaction_logs l
       LEFT JOIN users u ON u.user_id = l.user_id
       LEFT JOIN users a ON a.user_id = l.actor_id
       ORDER BY l.created_at DESC, l.log_id DESC
       LIMIT 200`
    );
    res.json({ success: true, data: logs });
  } catch (err) {
    next(err);
  }
}

async function adminCancelRefund(req, res, next) {
  try {
    const result = await transactionService.cancelJpvmTransaction({
      actorId: req.user.userId,
      actorRole: req.user.role,
      transactionId: assertPositiveInt(req.params.transactionId, 'transactionId'),
      reason: req.body?.reason || 'Admin authorized refund',
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function adminReleaseTokens(req, res, next) {
  try {
    const result = await transactionService.adminReleaseLockedTokens({
      adminId: req.user.userId,
      transactionId: assertPositiveInt(req.params.transactionId, 'transactionId'),
      reason: req.body?.reason || 'Admin authorized release',
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function getUserTransactionHistory(req, res, next) {
  try {
    const targetUserId = assertPositiveInt(req.params.userId, 'userId');
    const [wallet, jpvmTransactions, purchases, upiPayments] = await Promise.all([
      walletService.getWalletSummary(targetUserId),
      walletService.getWalletTransactions(targetUserId, req.query.filter || 'all'),
      jpvmService.getPurchaseHistory(targetUserId),
      paymentService.getUserUpiPayments(targetUserId)
    ]);
    res.json({
      success: true,
      data: { wallet, jpvmTransactions, purchases, upiPayments }
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getAllWallets,
  getAllTransactions,
  getAllDisputes,
  resolveDispute,
  getAuditLogs,
  adminCancelRefund,
  adminReleaseTokens,
  getUserTransactionHistory
};
