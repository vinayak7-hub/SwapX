const express = require('express');
const disputeController = require('../controllers/disputeController');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.post('/create', disputeController.createDispute);
router.get('/', disputeController.getDisputes);
router.get('/:disputeId', disputeController.getDispute);

module.exports = router;
