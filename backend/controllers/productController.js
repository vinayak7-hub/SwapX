const fs = require('fs');
const path = require('path');
const pool = require('../config/db');

const VALID_PRODUCT_TYPES = new Set(['SELL', 'LEND']);
const VALID_PRODUCT_STATUSES = new Set(['AVAILABLE', 'RESERVED', 'SOLD', 'LENT']);
const BLOCKED_DELETE_STATUSES = new Set(['RESERVED', 'SOLD', 'LENT']);

const backendRoot = path.resolve(__dirname, '..');
const uploadsRoot = path.join(backendRoot, 'uploads');

/**
 * Safely deletes a single local file inside backend/uploads given its public URL path
 * (e.g., /uploads/images/foo.png) or an absolute filesystem path under uploadsRoot.
 */
const safeDeleteLocalFile = async (fileRef) => {
  if (!fileRef || typeof fileRef !== 'string') return;

  const targetPath = path.isAbsolute(fileRef) && fileRef.startsWith(uploadsRoot)
    ? path.resolve(fileRef)
    : path.resolve(backendRoot, fileRef.replace(/^\/+/, ''));

  if (!targetPath.startsWith(uploadsRoot + path.sep)) {
    return;
  }

  try {
    await fs.promises.unlink(targetPath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to delete local upload file:', err.message);
    }
  }
};

/**
 * Removes newly uploaded files from req.files if a request fails validation or DB write.
 */
const cleanupRequestFiles = async (files) => {
  if (!files) return;
  const targets = [];
  if (files.image && files.image[0]) targets.push(files.image[0].path);
  if (files.notesPdf && files.notesPdf[0]) targets.push(files.notesPdf[0].path);
  await Promise.all(targets.map(safeDeleteLocalFile));
};

const getUploadedPaths = (files) => {
  const imageFile = files && files.image && files.image[0];
  const pdfFile = files && files.notesPdf && files.notesPdf[0];
  return {
    imageUrl: imageFile ? `/uploads/images/${imageFile.filename}` : null,
    notesPdfUrl: pdfFile ? `/uploads/pdfs/${pdfFile.filename}` : null,
  };
};

const parsePositiveId = (rawId) => {
  if (!/^\d+$/.test(String(rawId))) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseNonNegativePrice = (rawPrice) => {
  if (rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === '') {
    return null;
  }
  const num = Number(rawPrice);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number(num.toFixed(2));
};

const createProduct = async (req, res) => {
  try {
    const sellerUsn = req.user.usn;
    const {
      product_name,
      category,
      product_type,
      listed_price,
      product_description,
    } = req.body;

    const trimmedName = typeof product_name === 'string' ? product_name.trim() : '';
    const trimmedCategory = typeof category === 'string' ? category.trim() : '';
    const normalizedType = typeof product_type === 'string' ? product_type.trim().toUpperCase() : '';
    const parsedPrice = parseNonNegativePrice(listed_price);

    if (!trimmedName || !trimmedCategory || !VALID_PRODUCT_TYPES.has(normalizedType) || parsedPrice === null) {
      await cleanupRequestFiles(req.files);
      return res.status(400).json({
        error: 'Invalid input. Required: product_name, category, product_type (SELL or LEND), and non-negative listed_price.',
      });
    }

    const { imageUrl, notesPdfUrl } = getUploadedPaths(req.files);
    const description = typeof product_description === 'string' && product_description.trim() !== ''
      ? product_description.trim()
      : null;

    const [insertResult] = await pool.execute(
      `INSERT INTO PRODUCT
        (seller_usn, product_name, category, product_type, listed_price, product_description, image_url, notes_pdf_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sellerUsn,
        trimmedName,
        trimmedCategory,
        normalizedType,
        parsedPrice,
        description,
        imageUrl,
        notesPdfUrl,
      ]
    );

    const [rows] = await pool.execute(
      `SELECT product_id, seller_usn, product_name, category, product_type,
              listed_price, product_status, product_description, image_url, notes_pdf_url, created_at
       FROM PRODUCT
       WHERE product_id = ?`,
      [insertResult.insertId]
    );

    return res.status(201).json(rows[0]);
  } catch (err) {
    await cleanupRequestFiles(req.files);
    console.error('Error creating product:', err);
    return res.status(500).json({ error: 'Failed to create product.' });
  }
};

const getProducts = async (req, res) => {
  try {
    const { category, type, status, search } = req.query;
    const conditions = [];
    const params = [];

    if (typeof category === 'string' && category.trim() !== '') {
      conditions.push('p.category = ?');
      params.push(category.trim());
    }

    if (typeof type === 'string' && type.trim() !== '') {
      conditions.push('p.product_type = ?');
      params.push(type.trim().toUpperCase());
    }

    const normalizedStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
    if (!normalizedStatus) {
      conditions.push('p.product_status = ?');
      params.push('AVAILABLE');
    } else if (normalizedStatus !== 'ALL') {
      conditions.push('p.product_status = ?');
      params.push(normalizedStatus);
    }

    if (typeof search === 'string' && search.trim() !== '') {
      const term = `%${search.trim()}%`;
      conditions.push('(p.product_name LIKE ? OR p.product_description LIKE ?)');
      params.push(term, term);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [rows] = await pool.execute(
      `SELECT p.product_id, p.seller_usn, p.product_name, p.category, p.product_type,
              p.listed_price, p.product_status, p.product_description, p.image_url,
              p.notes_pdf_url, p.created_at,
              s.name AS seller_name, s.trust_score AS seller_trust_score
       FROM PRODUCT p
       INNER JOIN STUDENT s ON p.seller_usn = s.usn
       ${whereClause}
       ORDER BY p.created_at DESC`,
      params
    );

    return res.status(200).json(rows);
  } catch (err) {
    console.error('Error fetching products:', err);
    return res.status(500).json({ error: 'Failed to fetch products.' });
  }
};

const getMyListings = async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT product_id, seller_usn, product_name, category, product_type,
              listed_price, product_status, product_description, image_url, notes_pdf_url, created_at
       FROM PRODUCT
       WHERE seller_usn = ?
       ORDER BY created_at DESC`,
      [req.user.usn]
    );

    return res.status(200).json(rows);
  } catch (err) {
    console.error('Error fetching user listings:', err);
    return res.status(500).json({ error: 'Failed to fetch your listings.' });
  }
};

const getProductById = async (req, res) => {
  try {
    const productId = parsePositiveId(req.params.id);
    if (!productId) {
      return res.status(400).json({ error: 'Invalid product ID.' });
    }

    const [rows] = await pool.execute(
      `SELECT p.product_id, p.seller_usn, p.product_name, p.category, p.product_type,
              p.listed_price, p.product_status, p.product_description, p.image_url,
              p.notes_pdf_url, p.created_at,
              s.name AS seller_name, s.branch AS seller_branch,
              s.sem AS seller_sem, s.trust_score AS seller_trust_score
       FROM PRODUCT p
       INNER JOIN STUDENT s ON p.seller_usn = s.usn
       WHERE p.product_id = ?`,
      [productId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    return res.status(200).json(rows[0]);
  } catch (err) {
    console.error('Error fetching product by ID:', err);
    return res.status(500).json({ error: 'Failed to fetch product details.' });
  }
};

const updateProduct = async (req, res) => {
  try {
    const productId = parsePositiveId(req.params.id);
    if (!productId) {
      await cleanupRequestFiles(req.files);
      return res.status(400).json({ error: 'Invalid product ID.' });
    }

    const [existingRows] = await pool.execute(
      'SELECT * FROM PRODUCT WHERE product_id = ?',
      [productId]
    );

    if (existingRows.length === 0) {
      await cleanupRequestFiles(req.files);
      return res.status(404).json({ error: 'Product not found.' });
    }

    const existing = existingRows[0];
    if (existing.seller_usn !== req.user.usn) {
      await cleanupRequestFiles(req.files);
      return res.status(403).json({ error: 'Forbidden. You do not own this product.' });
    }

    const {
      product_name,
      category,
      product_type,
      product_status,
      listed_price,
      product_description,
    } = req.body;

    const updatedName = product_name !== undefined
      ? (typeof product_name === 'string' ? product_name.trim() : '')
      : existing.product_name;

    const updatedCategory = category !== undefined
      ? (typeof category === 'string' ? category.trim() : '')
      : existing.category;

    const updatedType = product_type !== undefined
      ? (typeof product_type === 'string' ? product_type.trim().toUpperCase() : '')
      : existing.product_type;

    const updatedStatus = product_status !== undefined
      ? (typeof product_status === 'string' ? product_status.trim().toUpperCase() : '')
      : existing.product_status;

    const updatedPrice = listed_price !== undefined
      ? parseNonNegativePrice(listed_price)
      : Number(existing.listed_price);

    if (
      !updatedName ||
      !updatedCategory ||
      !VALID_PRODUCT_TYPES.has(updatedType) ||
      !VALID_PRODUCT_STATUSES.has(updatedStatus) ||
      updatedPrice === null
    ) {
      await cleanupRequestFiles(req.files);
      return res.status(400).json({
        error: 'Invalid update values. Check product_name, category, product_type, product_status, and non-negative listed_price.',
      });
    }

    const updatedDescription = product_description !== undefined
      ? (typeof product_description === 'string' && product_description.trim() !== '' ? product_description.trim() : null)
      : existing.product_description;

    const { imageUrl: newImageUrl, notesPdfUrl: newPdfUrl } = getUploadedPaths(req.files);
    const updatedImageUrl = newImageUrl !== null ? newImageUrl : existing.image_url;
    const updatedPdfUrl = newPdfUrl !== null ? newPdfUrl : existing.notes_pdf_url;

    await pool.execute(
      `UPDATE PRODUCT
       SET product_name = ?,
           category = ?,
           product_type = ?,
           listed_price = ?,
           product_status = ?,
           product_description = ?,
           image_url = ?,
           notes_pdf_url = ?
       WHERE product_id = ? AND seller_usn = ?`,
      [
        updatedName,
        updatedCategory,
        updatedType,
        updatedPrice,
        updatedStatus,
        updatedDescription,
        updatedImageUrl,
        updatedPdfUrl,
        productId,
        req.user.usn,
      ]
    );

    if (newImageUrl && existing.image_url) {
      await safeDeleteLocalFile(existing.image_url);
    }
    if (newPdfUrl && existing.notes_pdf_url) {
      await safeDeleteLocalFile(existing.notes_pdf_url);
    }

    const [updatedRows] = await pool.execute(
      `SELECT product_id, seller_usn, product_name, category, product_type,
              listed_price, product_status, product_description, image_url, notes_pdf_url, created_at
       FROM PRODUCT
       WHERE product_id = ?`,
      [productId]
    );

    return res.status(200).json(updatedRows[0]);
  } catch (err) {
    await cleanupRequestFiles(req.files);
    console.error('Error updating product:', err);
    return res.status(500).json({ error: 'Failed to update product.' });
  }
};

const deleteProduct = async (req, res) => {
  try {
    const productId = parsePositiveId(req.params.id);
    if (!productId) {
      return res.status(400).json({ error: 'Invalid product ID.' });
    }

    const [existingRows] = await pool.execute(
      'SELECT product_id, seller_usn, product_status, image_url, notes_pdf_url FROM PRODUCT WHERE product_id = ?',
      [productId]
    );

    if (existingRows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const existing = existingRows[0];
    if (existing.seller_usn !== req.user.usn) {
      return res.status(403).json({ error: 'Forbidden. You do not own this product.' });
    }

    if (BLOCKED_DELETE_STATUSES.has(existing.product_status)) {
      return res.status(409).json({
        error: `Cannot delete product while its status is ${existing.product_status}.`,
      });
    }

    await pool.execute(
      'DELETE FROM PRODUCT WHERE product_id = ? AND seller_usn = ?',
      [productId, req.user.usn]
    );

    await Promise.all([
      safeDeleteLocalFile(existing.image_url),
      safeDeleteLocalFile(existing.notes_pdf_url),
    ]);

    return res.status(200).json({ message: 'Product deleted successfully.' });
  } catch (err) {
    console.error('Error deleting product:', err);
    return res.status(500).json({ error: 'Failed to delete product.' });
  }
};

module.exports = {
  createProduct,
  getProducts,
  getMyListings,
  getProductById,
  updateProduct,
  deleteProduct,
};
