const express = require('express');
const marketplaceController = require('../controllers/marketplaceController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');

const router = express.Router();

router.get('/products', marketplaceController.listProducts);
router.get('/tutoring', marketplaceController.listTutoring);

router.use(requireAuth);
router.post('/products', requireRole('seller', 'admin'), marketplaceController.createProduct);
router.post('/tutoring', requireRole('tutor', 'admin'), marketplaceController.createTutoring);
router.get('/activity', marketplaceController.getMyActivity);

module.exports = router;
