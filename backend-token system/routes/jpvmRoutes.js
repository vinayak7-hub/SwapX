const express = require('express');
const jpvmController = require('../controllers/jpvmController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

router.get('/config', jpvmController.getConfig);
router.post('/webhook', jpvmController.webhook);

router.use(requireAuth);
router.post('/purchase', jpvmController.purchase);
router.post('/payment/verify', jpvmController.verifyPayment);
router.post('/transfer', jpvmController.transfer);
router.get('/history', jpvmController.getHistory);

module.exports = router;
