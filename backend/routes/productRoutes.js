const express = require('express');
const verifyToken = require('../middleware/authMiddleware');
const { uploadProductFiles } = require('../middleware/uploadMiddleware');
const {
  createProduct,
  getProducts,
  getMyListings,
  getProductById,
  updateProduct,
  deleteProduct,
} = require('../controllers/productController');

const router = express.Router();

router.post('/', verifyToken, uploadProductFiles, createProduct);
router.get('/', getProducts);
router.get('/my-listings', verifyToken, getMyListings);
router.get('/:id', getProductById);
router.put('/:id', verifyToken, uploadProductFiles, updateProduct);
router.delete('/:id', verifyToken, deleteProduct);

module.exports = router;
