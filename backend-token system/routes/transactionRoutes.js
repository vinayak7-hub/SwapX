const express = require('express');
const transactionController = require('../controllers/transactionController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.post('/create', transactionController.createTransaction);
router.get('/:transactionId', transactionController.getTransaction);
router.post('/:transactionId/deliver', transactionController.markDelivered);
router.post('/:transactionId/confirm', transactionController.confirmTransaction);
router.post('/:transactionId/cancel', transactionController.cancelTransaction);

module.exports = router;
