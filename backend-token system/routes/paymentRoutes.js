const express = require('express');
const paymentController = require('../controllers/paymentController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

// Webhook endpoint for external UPI PSP verification (if configured)
router.post('/upi/webhook', paymentController.verifyUpi);

router.use(requireAuth);
router.post('/upi/details', paymentController.saveUpiDetails);
router.get('/upi/details', paymentController.getUpiDetails);
router.get('/upi/details/:userId', paymentController.getUpiDetails);
router.post('/upi/generate-qr', paymentController.generateQr);
router.post('/upi/submit-reference', paymentController.submitUpiReference);
router.post('/upi/verify', paymentController.verifyUpi);
router.post('/upi/:paymentId/confirm', paymentController.confirmUpiCompletion);
router.get('/upi/history', paymentController.getMyUpiPayments);

module.exports = router;
