const express = require('express');
const adminController = require('../controllers/adminController');
const { requireAuth } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');

const router = express.Router();

router.use(requireAuth);
router.use(requireAdmin);

router.get('/wallets', adminController.getAllWallets);
router.get('/transactions', adminController.getAllTransactions);
router.get('/users/:userId/transactions', adminController.getUserTransactionHistory);
router.get('/disputes', adminController.getAllDisputes);
router.post('/disputes/:disputeId/resolve', adminController.resolveDispute);
router.post('/transactions/:transactionId/refund', adminController.adminCancelRefund);
router.post('/transactions/:transactionId/release', adminController.adminReleaseTokens);
router.get('/logs', adminController.getAuditLogs);

module.exports = router;
