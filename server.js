require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const pool = require('./db');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Ensure upload directories exist
const UPLOAD_ROOT = path.join(__dirname, 'uploads');
const NOTES_DIR = path.join(UPLOAD_ROOT, 'notes');
const PRODUCTS_DIR = path.join(UPLOAD_ROOT, 'products');
[UPLOAD_ROOT, NOTES_DIR, PRODUCTS_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});
app.use('/uploads/products', express.static(PRODUCTS_DIR));

// ---------- Multer configs ----------
const pdfStorage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, NOTES_DIR),
  filename: (_, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}-${safe}`);
  }
});
const uploadPdf = multer({
  storage: pdfStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.mimetype === 'application/pdf' && ext === '.pdf') return cb(null, true);
    cb(new Error('Only PDF files (.pdf) up to 10MB are allowed.'));
  }
});

const imgStorage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, PRODUCTS_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.png';
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
  }
});
const uploadProductImg = multer({
  storage: imgStorage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (_, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowed.includes(file.mimetype)) return cb(null, true);
    cb(new Error('Only JPG, PNG, WEBP, or GIF images up to 5MB are allowed.'));
  }
});

// ---------- Validation ----------
const EMAIL_RE = /^[^\s@]+@kletech\.ac\.in$/i;
const USN_RE = /^[A-Z0-9]{10,12}$/;
const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
const DEPTS = ['CSE', 'ECE', 'EEE', 'ME', 'CV', 'BT', 'Other'];
const CATEGORIES = ['Books', 'Tech', 'Tools'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ROLES = ['buyer', 'seller', 'tutor'];

function validDob(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return d < new Date() && d.getUTCFullYear() >= 1950;
}

function parseSubjects(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(',');
  return [...new Set(arr.map((s) => String(s).trim()).filter(Boolean))];
}

function parseAvailability(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const slot of raw) {
    const day = String(slot?.day_of_week || slot?.day || '').trim();
    const time = String(slot?.time_slot || slot?.time || '').trim();
    if (!DAYS.includes(day) || !time) continue;
    const key = `${day}|${time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ day_of_week: day, time_slot: time });
  }
  return out;
}

function checkTutorPayload(b) {
  const bio = String(b.bio || '').trim();
  const loc = String(b.preferred_location || '').trim();
  const tokens = Number(b.tokens_per_session);
  const subjects = parseSubjects(b.subjects);
  const availability = parseAvailability(b.availability);
  if (bio.length < 10) return 'Please enter a short tutor description (at least 10 characters).';
  if (!loc) return 'Preferred offline teaching location is required.';
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > 10000) return 'Token charge per session must be between 1 and 10000.';
  if (subjects.length === 0) return 'Please enter at least one subject you can teach.';
  if (availability.length === 0) return 'Please add at least one available day and time slot.';
  return null;
}

function checkSignup(b) {
  if (!ROLES.includes(b.role)) return 'Invalid role';
  if (!EMAIL_RE.test((b.email || '').trim())) return 'Use your college email ending in @kletech.ac.in';
  if (!(b.name || '').trim()) return 'Name is required';
  if (!USN_RE.test((b.usn || '').trim().toUpperCase())) return 'Enter a valid USN (10-12 letters/digits)';
  const sem = Number(b.semester);
  if (!Number.isInteger(sem) || sem < 1 || sem > 8) return 'Select a semester (1-8)';
  if (!DEPTS.includes(b.dept)) return 'Select a department';
  if (!validDob(b.dob)) return 'Enter a valid date of birth';
  if (!b.password || b.password.length < 8) return 'Password must be at least 8 characters';
  if (b.role === 'seller' && !UPI_RE.test((b.upi_id || '').trim())) return 'Enter a valid UPI ID (like name@bank)';
  if (b.role === 'tutor') return checkTutorPayload(b);
  return null;
}

// ---------- Helpers ----------
const makeToken = (id) => jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '7d' });

function publicUser(u) {
  return {
    id: u.id,
    usn: u.usn,
    name: u.name,
    email: u.email,
    semester: u.semester,
    dept: u.dept,
    dob: u.dob,
    isBuyer: !!u.is_buyer,
    isSeller: !!u.is_seller,
    isTutor: !!u.is_tutor,
    upiId: u.upi_id
  };
}

async function ensureWallet(conn, userId) {
  const [rows] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [userId]);
  if (rows.length > 0) return rows[0];
  await conn.query(
    'INSERT INTO wallets (user_id, balance, total_received, total_spent) VALUES (?, 500, 500, 0)',
    [userId]
  );
  await conn.query(
    `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id)
     VALUES (?, 'credit', 500, 500, 'Welcome token balance', 'welcome', ?)`,
    [userId, userId]
  );
  const [created] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [userId]);
  return created[0];
}

async function saveTutorDetails(conn, userId, b) {
  const bio = String(b.bio || '').trim();
  const experience = String(b.experience || '').trim() || null;
  const preferredLocation = String(b.preferred_location || '').trim();
  const tokensPerSession = Number(b.tokens_per_session);
  const subjects = parseSubjects(b.subjects);
  const availability = parseAvailability(b.availability);

  const [existing] = await conn.query('SELECT id FROM tutors WHERE user_id = ?', [userId]);
  let tutorId;
  if (existing.length > 0) {
    tutorId = existing[0].id;
    await conn.query(
      `UPDATE tutors SET bio = ?, experience = ?, preferred_location = ?, tokens_per_session = ?, is_active = 1
       WHERE id = ?`,
      [bio, experience, preferredLocation, tokensPerSession, tutorId]
    );
  } else {
    const [ins] = await conn.query(
      `INSERT INTO tutors (user_id, bio, experience, preferred_location, tokens_per_session)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, bio, experience, preferredLocation, tokensPerSession]
    );
    tutorId = ins.insertId;
  }

  await conn.query('DELETE FROM tutor_subjects WHERE tutor_id = ?', [tutorId]);
  for (const subj of subjects) {
    await conn.query('INSERT INTO tutor_subjects (tutor_id, subject_name) VALUES (?, ?)', [tutorId, subj]);
  }

  // Sync availability without breaking existing booking FKs
  const [oldSlots] = await conn.query('SELECT id, day_of_week, time_slot FROM tutor_availability WHERE tutor_id = ?', [tutorId]);
  const desiredKeys = new Set(availability.map((s) => `${s.day_of_week}|${s.time_slot}`));
  for (const old of oldSlots) {
    const k = `${old.day_of_week}|${old.time_slot}`;
    if (!desiredKeys.has(k)) {
      await conn.query('UPDATE tutor_availability SET is_available = 0 WHERE id = ?', [old.id]);
    }
  }
  for (const s of availability) {
    await conn.query(
      `INSERT INTO tutor_availability (tutor_id, day_of_week, time_slot, is_available)
       VALUES (?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE is_available = 1`,
      [tutorId, s.day_of_week, s.time_slot]
    );
  }
  return tutorId;
}

// ---------- Auth Middleware ----------
async function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const [rows] = await pool.query('SELECT * FROM users WHERE id = ?', [decoded.id]);
    if (!rows[0]) return res.status(401).json({ error: 'User not found' });
    req.userId = rows[0].id;
    req.user = rows[0];
    next();
  } catch {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
}

const requireBuyer = (req, res, next) => {
  if (!req.user.is_buyer) return res.status(403).json({ error: 'Buyer role required for this action.' });
  next();
};
const requireSeller = (req, res, next) => {
  if (!req.user.is_seller) return res.status(403).json({ error: 'Seller role required for this action.' });
  next();
};
const requireTutor = (req, res, next) => {
  if (!req.user.is_tutor) return res.status(403).json({ error: 'Tutor role required for this action.' });
  next();
};

// ============================================================
// AUTH ROUTES
// ============================================================
app.post('/api/signup', async (req, res) => {
  const b = req.body || {};
  const err = checkSignup(b);
  if (err) return res.status(400).json({ error: err });

  const usn = b.usn.trim().toUpperCase();
  const email = b.email.trim().toLowerCase();

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [dupe] = await conn.query('SELECT usn, email FROM users WHERE usn = ? OR email = ?', [usn, email]);
    if (dupe.length) {
      await conn.rollback();
      const msg = dupe[0].usn === usn
        ? 'This USN is already registered. Log in instead (you can add other roles after logging in).'
        : 'This email is already registered.';
      return res.status(409).json({ error: msg });
    }

    const hash = await bcrypt.hash(b.password, 10);
    const [r] = await conn.query(
      `INSERT INTO users (usn, email, name, semester, dept, dob, password_hash, is_buyer, is_seller, is_tutor, upi_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        usn, email, b.name.trim(), Number(b.semester), b.dept, b.dob, hash,
        b.role === 'buyer' ? 1 : 0,
        b.role === 'seller' ? 1 : 0,
        b.role === 'tutor' ? 1 : 0,
        b.role === 'seller' ? b.upi_id.trim() : null
      ]
    );
    const userId = r.insertId;
    await ensureWallet(conn, userId);
    if (b.role === 'tutor') {
      await saveTutorDetails(conn, userId, b);
    }

    const [rows] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
    await conn.commit();
    res.status(201).json({ token: makeToken(userId), user: publicUser(rows[0]) });
  } catch (e) {
    await conn.rollback();
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'USN or email already registered.' });
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  } finally {
    conn.release();
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { role, usn, password } = req.body || {};
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (!usn || !password) return res.status(400).json({ error: 'Enter your USN and password' });

    const [rows] = await pool.query('SELECT * FROM users WHERE usn = ?', [usn.trim().toUpperCase()]);
    const u = rows[0];
    if (!u || !(await bcrypt.compare(password, u.password_hash))) {
      return res.status(401).json({ error: 'Invalid USN or password' });
    }

    const hasRole = role === 'seller' ? !!u.is_seller : role === 'tutor' ? !!u.is_tutor : !!u.is_buyer;
    res.json({ token: makeToken(u.id), user: publicUser(u), hasRole });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/me', auth, async (req, res) => {
  const wallet = await ensureWallet(pool, req.userId);
  res.json({
    user: publicUser(req.user),
    wallet: {
      balance: wallet.balance,
      totalReceived: wallet.total_received,
      totalSpent: wallet.total_spent
    }
  });
});

app.post('/api/add-role', auth, async (req, res) => {
  const b = req.body || {};
  const { role, upi_id } = b;
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (role === 'seller' && !UPI_RE.test((upi_id || '').trim())) {
    return res.status(400).json({ error: 'Enter a valid UPI ID (like name@bank)' });
  }
  if (role === 'tutor') {
    const err = checkTutorPayload(b);
    if (err) return res.status(400).json({ error: err });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (role === 'seller') {
      await conn.query('UPDATE users SET is_seller = 1, upi_id = ? WHERE id = ?', [upi_id.trim(), req.userId]);
    } else if (role === 'buyer') {
      await conn.query('UPDATE users SET is_buyer = 1 WHERE id = ?', [req.userId]);
    } else if (role === 'tutor') {
      await conn.query('UPDATE users SET is_tutor = 1 WHERE id = ?', [req.userId]);
      await saveTutorDetails(conn, req.userId, b);
    }
    const [rows] = await conn.query('SELECT * FROM users WHERE id = ?', [req.userId]);
    await conn.commit();
    res.json({ user: publicUser(rows[0]) });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  } finally {
    conn.release();
  }
});

// ============================================================
// WALLET & TOKEN ROUTES
// ============================================================
app.get('/api/wallet', auth, async (req, res) => {
  try {
    const wallet = await ensureWallet(pool, req.userId);
    const [txs] = await pool.query(
      `SELECT id, type, amount, balance_after, description, reference_type, reference_id, created_at
       FROM token_transactions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
      [req.userId]
    );
    res.json({
      wallet: {
        balance: wallet.balance,
        totalReceived: wallet.total_received,
        totalSpent: wallet.total_spent
      },
      transactions: txs
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load wallet' });
  }
});

app.post('/api/wallet/transfer', auth, async (req, res) => {
  const { recipientUsn, amount, description, idempotencyKey } = req.body || {};
  const amt = Number(amount);
  if (!recipientUsn || !Number.isInteger(amt) || amt <= 0) {
    return res.status(400).json({ error: 'Provide a valid recipient USN and positive integer token amount.' });
  }
  const cleanUsn = String(recipientUsn).trim().toUpperCase();
  if (cleanUsn === req.user.usn) return res.status(400).json({ error: 'Cannot transfer tokens to yourself.' });

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (idempotencyKey) {
      const [dup] = await conn.query('SELECT id FROM token_transactions WHERE idempotency_key = ?', [String(idempotencyKey)]);
      if (dup.length) {
        await conn.rollback();
        return res.status(409).json({ error: 'Duplicate transfer request.' });
      }
    }

    const [recRows] = await conn.query('SELECT id, name, usn FROM users WHERE usn = ?', [cleanUsn]);
    if (!recRows.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Recipient USN not found.' });
    }
    const recipient = recRows[0];

    await ensureWallet(conn, req.userId);
    await ensureWallet(conn, recipient.id);

    const firstId = Math.min(req.userId, recipient.id);
    const secondId = Math.max(req.userId, recipient.id);
    await conn.query('SELECT * FROM wallets WHERE user_id IN (?, ?) ORDER BY user_id FOR UPDATE', [firstId, secondId]);

    const [[senderW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [req.userId]);
    const [[recW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [recipient.id]);

    if (senderW.balance < amt) {
      await conn.rollback();
      return res.status(400).json({ error: 'Insufficient token balance.' });
    }

    const newSenderBal = senderW.balance - amt;
    const newRecBal = recW.balance + amt;

    await conn.query('UPDATE wallets SET balance = ?, total_spent = total_spent + ? WHERE user_id = ?', [newSenderBal, amt, req.userId]);
    await conn.query('UPDATE wallets SET balance = ?, total_received = total_received + ? WHERE user_id = ?', [newRecBal, amt, recipient.id]);

    const desc = String(description || `Token transfer to ${recipient.name}`).slice(0, 200);
    await conn.query(
      `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id, idempotency_key)
       VALUES (?, 'debit', ?, ?, ?, 'transfer', ?, ?)`,
      [req.userId, amt, newSenderBal, desc, recipient.id, idempotencyKey ? `${idempotencyKey}:d` : null]
    );
    await conn.query(
      `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id, idempotency_key)
       VALUES (?, 'credit', ?, ?, ?, 'transfer', ?, ?)`,
      [recipient.id, amt, newRecBal, `Token transfer from ${req.user.name}`, req.userId, idempotencyKey ? `${idempotencyKey}:c` : null]
    );

    await conn.commit();
    res.json({ balance: newSenderBal, message: `Transferred ${amt} tokens to ${recipient.name}` });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Token transfer failed' });
  } finally {
    conn.release();
  }
});

// ============================================================
// MARKETPLACE PRODUCT ROUTES
// ============================================================
app.get('/api/products', async (req, res) => {
  try {
    const { category, search, includeSold } = req.query;
    let sql = `
      SELECT p.id, p.seller_id, p.title, p.description, p.price, p.category, p.stock, p.image_url, p.status, p.created_at,
             u.name AS seller_name, u.usn AS seller_usn, u.dept AS seller_dept
      FROM products p
      JOIN users u ON u.id = p.seller_id
      WHERE 1=1
    `;
    const params = [];
    if (includeSold !== 'true') {
      sql += ` AND p.status = 'Active' AND p.stock > 0`;
    }
    if (category && category !== 'All' && CATEGORIES.includes(category)) {
      sql += ` AND p.category = ?`;
      params.push(category);
    }
    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      sql += ` AND (p.title LIKE ? OR p.description LIKE ? OR p.category LIKE ? OR u.name LIKE ?)`;
      params.push(q, q, q, q);
    }
    sql += ` ORDER BY p.created_at DESC, p.id DESC`;
    const [rows] = await pool.query(sql, params);
    res.json({ products: rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load products' });
  }
});

app.get('/api/products/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT p.*, u.name AS seller_name, u.usn AS seller_usn, u.dept AS seller_dept, u.semester AS seller_semester
       FROM products p JOIN users u ON u.id = p.seller_id WHERE p.id = ?`,
      [Number(req.params.id)]
    );
    if (!rows.length) return res.status(404).json({ error: 'Product not found' });
    res.json({ product: rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load product' });
  }
});

app.post('/api/products', auth, requireSeller, uploadProductImg.single('image'), async (req, res) => {
  try {
    const { title, description, price, category, stock, imageDataUrl } = req.body || {};
    const cleanTitle = String(title || '').trim();
    const cleanDesc = String(description || '').trim();
    const numPrice = Number(price);
    const numStock = stock === undefined || stock === '' ? 1 : Number(stock);

    if (!cleanTitle || !cleanDesc) return res.status(400).json({ error: 'Title and description are required.' });
    if (!Number.isFinite(numPrice) || numPrice <= 0) return res.status(400).json({ error: 'Price must be greater than 0.' });
    if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Invalid category.' });
    if (!Number.isInteger(numStock) || numStock < 1 || numStock > 999) return res.status(400).json({ error: 'Stock must be between 1 and 999.' });

    let imageUrl = null;
    if (req.file) {
      imageUrl = `/uploads/products/${req.file.filename}`;
    } else if (imageDataUrl && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(imageDataUrl)) {
      imageUrl = imageDataUrl;
    } else {
      return res.status(400).json({ error: 'Product image is required.' });
    }

    const [ins] = await pool.query(
      `INSERT INTO products (seller_id, title, description, price, category, stock, image_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Active')`,
      [req.userId, cleanTitle, cleanDesc, numPrice.toFixed(2), category, numStock, imageUrl]
    );
    const [[product]] = await pool.query('SELECT * FROM products WHERE id = ?', [ins.insertId]);
    res.status(201).json({ product });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || 'Failed to publish product' });
  }
});

app.get('/api/seller/products', auth, requireSeller, async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM products WHERE seller_id = ? ORDER BY created_at DESC, id DESC',
      [req.userId]
    );
    res.json({ products: rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load seller inventory' });
  }
});

app.patch('/api/products/:id', auth, requireSeller, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [rows] = await pool.query('SELECT * FROM products WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Product not found' });
    if (rows[0].seller_id !== req.userId) return res.status(403).json({ error: 'You do not own this listing.' });

    const { status, stock, price, title, description } = req.body || {};
    const nextStatus = ['Active', 'Sold'].includes(status) ? status : rows[0].status;
    const nextStock = stock !== undefined ? Math.max(0, Number(stock)) : (nextStatus === 'Sold' ? 0 : Math.max(1, rows[0].stock));
    const nextPrice = price !== undefined && Number(price) > 0 ? Number(price).toFixed(2) : rows[0].price;
    const nextTitle = title ? String(title).trim() : rows[0].title;
    const nextDesc = description ? String(description).trim() : rows[0].description;

    await pool.query(
      'UPDATE products SET title = ?, description = ?, price = ?, stock = ?, status = ? WHERE id = ?',
      [nextTitle, nextDesc, nextPrice, nextStock, nextStatus, id]
    );
    const [[updated]] = await pool.query('SELECT * FROM products WHERE id = ?', [id]);
    res.json({ product: updated });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to update product' });
  }
});

app.delete('/api/products/:id', auth, requireSeller, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [rows] = await pool.query('SELECT * FROM products WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Product not found' });
    if (rows[0].seller_id !== req.userId) return res.status(403).json({ error: 'You do not own this listing.' });

    const [ordered] = await pool.query('SELECT id FROM order_items WHERE product_id = ? LIMIT 1', [id]);
    if (ordered.length) {
      await pool.query("UPDATE products SET status = 'Sold', stock = 0 WHERE id = ?", [id]);
      return res.json({ archived: true, message: 'Listing has existing orders, so it was marked Sold/Archived.' });
    }
    await pool.query('DELETE FROM products WHERE id = ?', [id]);
    res.json({ deleted: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to delete product' });
  }
});

// Product messages (Buyer <-> Seller)
app.get('/api/products/:id/messages', auth, async (req, res) => {
  try {
    const prodId = Number(req.params.id);
    const [msgs] = await pool.query(
      `SELECT pm.*, u.name AS sender_name
       FROM product_messages pm JOIN users u ON u.id = pm.sender_id
       WHERE pm.product_id = ? AND (pm.sender_id = ? OR pm.receiver_id = ?)
       ORDER BY pm.created_at ASC, pm.id ASC`,
      [prodId, req.userId, req.userId]
    );
    res.json({ messages: msgs });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load messages' });
  }
});

app.post('/api/products/:id/messages', auth, async (req, res) => {
  try {
    const prodId = Number(req.params.id);
    const text = String(req.body?.message || '').trim();
    if (!text) return res.status(400).json({ error: 'Message cannot be empty.' });

    const [[prod]] = await pool.query('SELECT id, seller_id FROM products WHERE id = ?', [prodId]);
    if (!prod) return res.status(404).json({ error: 'Product not found.' });

    const receiverId = req.body?.receiverId ? Number(req.body.receiverId) : prod.seller_id;
    if (receiverId === req.userId) return res.status(400).json({ error: 'Cannot message yourself.' });

    const [ins] = await pool.query(
      'INSERT INTO product_messages (product_id, sender_id, receiver_id, message) VALUES (?, ?, ?, ?)',
      [prodId, req.userId, receiverId, text]
    );
    const [[msg]] = await pool.query('SELECT * FROM product_messages WHERE id = ?', [ins.insertId]);
    res.status(201).json({ message: msg });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// ============================================================
// CART ROUTES (Buyer-only, DB-backed, Single-Seller Enforced)
// ============================================================
async function getCartData(conn, buyerId) {
  const [carts] = await conn.query(
    `SELECT c.id, c.seller_id, u.name AS seller_name, u.upi_id AS seller_upi_id
     FROM carts c LEFT JOIN users u ON u.id = c.seller_id
     WHERE c.buyer_id = ?`,
    [buyerId]
  );
  if (!carts.length) {
    return { sellerId: null, sellerName: null, sellerUpiId: null, items: [], totalAmount: 0, itemCount: 0 };
  }
  const cart = carts[0];
  const [items] = await conn.query(
    `SELECT ci.id, ci.product_id, ci.quantity,
            p.title, p.price, p.stock, p.image_url, p.status, p.seller_id,
            u.name AS seller_name
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     JOIN users u ON u.id = p.seller_id
     WHERE ci.cart_id = ?
     ORDER BY ci.created_at ASC`,
    [cart.id]
  );

  let totalAmount = 0;
  let itemCount = 0;
  const formatted = items.map((it) => {
    const unitPrice = Number(it.price);
    const subtotal = Number((unitPrice * it.quantity).toFixed(2));
    totalAmount += subtotal;
    itemCount += it.quantity;
    return {
      id: it.id,
      productId: it.product_id,
      title: it.title,
      price: unitPrice,
      quantity: it.quantity,
      stock: it.stock,
      status: it.status,
      imageUrl: it.image_url,
      sellerId: it.seller_id,
      sellerName: it.seller_name,
      subtotal
    };
  });

  return {
    sellerId: cart.seller_id,
    sellerName: cart.seller_name,
    sellerUpiId: cart.seller_upi_id,
    items: formatted,
    totalAmount: Number(totalAmount.toFixed(2)),
    itemCount
  };
}

app.get('/api/cart', auth, requireBuyer, async (req, res) => {
  try {
    const data = await getCartData(pool, req.userId);
    res.json(data);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load cart' });
  }
});

app.post('/api/cart/items', auth, requireBuyer, async (req, res) => {
  const { productId, quantity = 1, clearExisting = false } = req.body || {};
  const prodId = Number(productId);
  const qty = Number(quantity);
  if (!Number.isInteger(prodId) || !Number.isInteger(qty) || qty < 1) {
    return res.status(400).json({ error: 'Invalid product or quantity.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [pRows] = await conn.query(
      `SELECT p.*, u.name AS seller_name FROM products p JOIN users u ON u.id = p.seller_id WHERE p.id = ? FOR UPDATE`,
      [prodId]
    );
    if (!pRows.length) {
      await conn.rollback();
      return res.status(404).json({ error: 'Product not found.' });
    }
    const product = pRows[0];
    if (product.seller_id === req.userId) {
      await conn.rollback();
      return res.status(400).json({ error: 'You cannot add your own listing to your cart.' });
    }
    if (product.status !== 'Active' || product.stock < 1) {
      await conn.rollback();
      return res.status(400).json({ error: 'This product is currently sold out or unavailable.' });
    }
    if (qty > product.stock) {
      await conn.rollback();
      return res.status(400).json({ error: `Only ${product.stock} unit(s) available in stock.` });
    }

    // Ensure cart row exists
    await conn.query('INSERT IGNORE INTO carts (buyer_id, seller_id) VALUES (?, NULL)', [req.userId]);
    const [[cart]] = await conn.query(
      `SELECT c.*, u.name AS seller_name FROM carts c LEFT JOIN users u ON u.id = c.seller_id WHERE c.buyer_id = ? FOR UPDATE`,
      [req.userId]
    );

    const [existingItems] = await conn.query('SELECT * FROM cart_items WHERE cart_id = ?', [cart.id]);

    if (existingItems.length > 0 && cart.seller_id && cart.seller_id !== product.seller_id) {
      if (!clearExisting) {
        await conn.rollback();
        return res.status(409).json({
          code: 'DIFFERENT_SELLER',
          error: 'Your cart already contains products from another seller. You can purchase items from only one seller at a time. Clear your existing cart to continue with this seller.',
          existingSellerName: cart.seller_name || 'another seller',
          newSellerName: product.seller_name
        });
      }
      await conn.query('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
    }

    const existingItem = !clearExisting ? existingItems.find((i) => i.product_id === prodId) : null;
    const nextQty = (existingItem ? existingItem.quantity : 0) + qty;
    if (nextQty > product.stock) {
      await conn.rollback();
      return res.status(400).json({ error: `Cannot add more. Maximum available stock is ${product.stock}.` });
    }

    await conn.query('UPDATE carts SET seller_id = ? WHERE id = ?', [product.seller_id, cart.id]);
    if (existingItem) {
      await conn.query('UPDATE cart_items SET quantity = ? WHERE id = ?', [nextQty, existingItem.id]);
    } else {
      await conn.query('INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)', [cart.id, prodId, qty]);
    }

    await conn.commit();
    const updated = await getCartData(pool, req.userId);
    res.json(updated);
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to add item to cart' });
  } finally {
    conn.release();
  }
});

app.patch('/api/cart/items/:productId', auth, requireBuyer, async (req, res) => {
  const prodId = Number(req.params.productId);
  const qty = Number(req.body?.quantity);
  if (!Number.isInteger(prodId) || !Number.isInteger(qty)) {
    return res.status(400).json({ error: 'Invalid product or quantity.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[cart]] = await conn.query('SELECT * FROM carts WHERE buyer_id = ? FOR UPDATE', [req.userId]);
    if (!cart) {
      await conn.rollback();
      return res.status(404).json({ error: 'Cart not found.' });
    }

    if (qty <= 0) {
      await conn.query('DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?', [cart.id, prodId]);
      const [rem] = await conn.query('SELECT id FROM cart_items WHERE cart_id = ?', [cart.id]);
      if (rem.length === 0) await conn.query('UPDATE carts SET seller_id = NULL WHERE id = ?', [cart.id]);
    } else {
      const [[prod]] = await conn.query('SELECT stock, status FROM products WHERE id = ?', [prodId]);
      if (!prod || prod.status !== 'Active') {
        await conn.rollback();
        return res.status(400).json({ error: 'Product is no longer available.' });
      }
      if (qty > prod.stock) {
        await conn.rollback();
        return res.status(400).json({ error: `Only ${prod.stock} unit(s) available in stock.` });
      }
      await conn.query('UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND product_id = ?', [qty, cart.id, prodId]);
    }

    await conn.commit();
    const updated = await getCartData(pool, req.userId);
    res.json(updated);
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to update cart' });
  } finally {
    conn.release();
  }
});

app.delete('/api/cart/items/:productId', auth, requireBuyer, async (req, res) => {
  const prodId = Number(req.params.productId);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[cart]] = await conn.query('SELECT * FROM carts WHERE buyer_id = ? FOR UPDATE', [req.userId]);
    if (cart) {
      await conn.query('DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?', [cart.id, prodId]);
      const [rem] = await conn.query('SELECT id FROM cart_items WHERE cart_id = ?', [cart.id]);
      if (rem.length === 0) await conn.query('UPDATE carts SET seller_id = NULL WHERE id = ?', [cart.id]);
    }
    await conn.commit();
    const updated = await getCartData(pool, req.userId);
    res.json(updated);
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to remove item' });
  } finally {
    conn.release();
  }
});

app.delete('/api/cart', auth, requireBuyer, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[cart]] = await conn.query('SELECT id FROM carts WHERE buyer_id = ? FOR UPDATE', [req.userId]);
    if (cart) {
      await conn.query('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
      await conn.query('UPDATE carts SET seller_id = NULL WHERE id = ?', [cart.id]);
    }
    await conn.commit();
    res.json({ sellerId: null, sellerName: null, sellerUpiId: null, items: [], totalAmount: 0, itemCount: 0 });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to clear cart' });
  } finally {
    conn.release();
  }
});

// ============================================================
// CHECKOUT & ORDER ROUTES (Tokens, UPI, COD - NO ESCROW)
// ============================================================
app.get('/api/checkout', auth, requireBuyer, async (req, res) => {
  try {
    const cart = await getCartData(pool, req.userId);
    if (!cart.items.length) return res.status(400).json({ error: 'Your cart is empty.' });

    for (const item of cart.items) {
      if (item.status !== 'Active' || item.quantity > item.stock) {
        return res.status(400).json({ error: `"${item.title}" has insufficient stock (${item.stock} available).` });
      }
    }

    const wallet = await ensureWallet(pool, req.userId);
    const tokenCost = Math.round(cart.totalAmount);
    const txRef = `SWX${req.userId}-${Date.now().toString().slice(-6)}`;
    const upiUri = cart.sellerUpiId
      ? `upi://pay?pa=${encodeURIComponent(cart.sellerUpiId)}&pn=${encodeURIComponent(cart.sellerName || 'SwapX Seller')}&am=${cart.totalAmount.toFixed(2)}&cu=INR&tr=${encodeURIComponent(txRef)}`
      : null;

    res.json({
      ...cart,
      tokenBalance: wallet.balance,
      tokenCost,
      upiUri,
      txRef
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to prepare checkout' });
  }
});

app.post('/api/checkout/place-order', auth, requireBuyer, async (req, res) => {
  const { paymentMethod, upiRef, idempotencyKey } = req.body || {};
  if (!['TOKENS', 'UPI', 'COD'].includes(paymentMethod)) {
    return res.status(400).json({ error: 'Select a valid payment method (TOKENS, UPI, or COD).' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    if (idempotencyKey) {
      const [dup] = await conn.query('SELECT id FROM orders WHERE idempotency_key = ?', [String(idempotencyKey)]);
      if (dup.length) {
        await conn.rollback();
        return res.status(409).json({ error: 'This order has already been submitted.' });
      }
    }

    const [[cart]] = await conn.query(
      `SELECT c.*, u.upi_id AS seller_upi_id, u.name AS seller_name
       FROM carts c LEFT JOIN users u ON u.id = c.seller_id
       WHERE c.buyer_id = ? FOR UPDATE`,
      [req.userId]
    );
    if (!cart || !cart.seller_id) {
      await conn.rollback();
      return res.status(400).json({ error: 'Your cart is empty.' });
    }
    if (cart.seller_id === req.userId) {
      await conn.rollback();
      return res.status(400).json({ error: 'Cannot purchase your own products.' });
    }

    const [items] = await conn.query(
      `SELECT ci.product_id, ci.quantity, p.title, p.price, p.stock, p.status, p.seller_id
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.cart_id = ? FOR UPDATE`,
      [cart.id]
    );
    if (!items.length) {
      await conn.rollback();
      return res.status(400).json({ error: 'Your cart is empty.' });
    }

    let totalAmount = 0;
    for (const it of items) {
      if (it.seller_id !== cart.seller_id) {
        await conn.rollback();
        return res.status(400).json({ error: 'Cart integrity error: multiple sellers detected.' });
      }
      if (it.status !== 'Active' || it.stock < it.quantity) {
        await conn.rollback();
        return res.status(400).json({ error: `"${it.title}" only has ${it.stock} left in stock.` });
      }
      totalAmount += Number(it.price) * it.quantity;
    }
    totalAmount = Number(totalAmount.toFixed(2));
    const tokenCost = Math.round(totalAmount);

    let paymentStatus = 'Pending';
    let orderStatus = 'Placed';

    if (paymentMethod === 'TOKENS') {
      await ensureWallet(conn, req.userId);
      await ensureWallet(conn, cart.seller_id);

      const firstId = Math.min(req.userId, cart.seller_id);
      const secondId = Math.max(req.userId, cart.seller_id);
      await conn.query('SELECT * FROM wallets WHERE user_id IN (?, ?) ORDER BY user_id FOR UPDATE', [firstId, secondId]);

      const [[buyerW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [req.userId]);
      const [[sellerW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [cart.seller_id]);

      if (buyerW.balance < tokenCost) {
        await conn.rollback();
        return res.status(400).json({
          error: 'Insufficient token balance. Please choose another payment method or earn more tokens.'
        });
      }

      const newBuyerBal = buyerW.balance - tokenCost;
      const newSellerBal = sellerW.balance + tokenCost;

      await conn.query('UPDATE wallets SET balance = ?, total_spent = total_spent + ? WHERE user_id = ?', [newBuyerBal, tokenCost, req.userId]);
      await conn.query('UPDATE wallets SET balance = ?, total_received = total_received + ? WHERE user_id = ?', [newSellerBal, tokenCost, cart.seller_id]);

      paymentStatus = 'Paid';
      orderStatus = 'Confirmed';
    } else if (paymentMethod === 'UPI') {
      if (!cart.seller_upi_id) {
        await conn.rollback();
        return res.status(400).json({ error: 'Seller has not configured a UPI ID.' });
      }
      paymentStatus = 'Pending Verification';
      orderStatus = 'Placed';
    } else if (paymentMethod === 'COD') {
      paymentStatus = 'Pending';
      orderStatus = 'Placed';
    }

    const [orderRes] = await conn.query(
      `INSERT INTO orders (buyer_id, seller_id, total_amount, payment_method, payment_status, order_status, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.userId, cart.seller_id, totalAmount.toFixed(2), paymentMethod, paymentStatus, orderStatus, idempotencyKey || null]
    );
    const orderId = orderRes.insertId;

    for (const it of items) {
      const sub = Number((Number(it.price) * it.quantity).toFixed(2));
      await conn.query(
        `INSERT INTO order_items (order_id, product_id, title, unit_price, quantity, subtotal)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [orderId, it.product_id, it.title, Number(it.price).toFixed(2), it.quantity, sub.toFixed(2)]
      );
      const nextStock = it.stock - it.quantity;
      const nextProdStatus = nextStock <= 0 ? 'Sold' : 'Active';
      await conn.query('UPDATE products SET stock = ?, status = ? WHERE id = ?', [Math.max(0, nextStock), nextProdStatus, it.product_id]);
    }

    await conn.query(
      `INSERT INTO payments (order_id, buyer_id, seller_id, method, amount, upi_id, upi_ref, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderId, req.userId, cart.seller_id, paymentMethod, totalAmount.toFixed(2),
        paymentMethod === 'UPI' ? cart.seller_upi_id : null,
        paymentMethod === 'UPI' ? (String(upiRef || '').trim() || null) : null,
        paymentStatus
      ]
    );

    if (paymentMethod === 'TOKENS') {
      const [[buyerW]] = await conn.query('SELECT balance FROM wallets WHERE user_id = ?', [req.userId]);
      const [[sellerW]] = await conn.query('SELECT balance FROM wallets WHERE user_id = ?', [cart.seller_id]);
      await conn.query(
        `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id, idempotency_key)
         VALUES (?, 'debit', ?, ?, ?, 'order', ?, ?)`,
        [req.userId, tokenCost, buyerW.balance, `Order #${orderId} payment to ${cart.seller_name}`, orderId, idempotencyKey ? `${idempotencyKey}:od` : null]
      );
      await conn.query(
        `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id, idempotency_key)
         VALUES (?, 'credit', ?, ?, ?, 'order', ?, ?)`,
        [cart.seller_id, tokenCost, sellerW.balance, `Order #${orderId} payment from ${req.user.name}`, orderId, idempotencyKey ? `${idempotencyKey}:oc` : null]
      );
    }

    // Clear cart
    await conn.query('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
    await conn.query('UPDATE carts SET seller_id = NULL WHERE id = ?', [cart.id]);

    await conn.commit();
    res.status(201).json({
      orderId,
      totalAmount,
      paymentMethod,
      paymentStatus,
      orderStatus
    });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Order placement failed' });
  } finally {
    conn.release();
  }
});

app.get('/api/orders', auth, async (req, res) => {
  try {
    const [orders] = await pool.query(
      `SELECT o.*, u.name AS seller_name, u.usn AS seller_usn, p.upi_ref
       FROM orders o
       JOIN users u ON u.id = o.seller_id
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.buyer_id = ?
       ORDER BY o.created_at DESC, o.id DESC`,
      [req.userId]
    );
    for (const o of orders) {
      const [items] = await pool.query('SELECT * FROM order_items WHERE order_id = ?', [o.id]);
      o.items = items;
    }
    res.json({ orders });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load orders' });
  }
});

app.get('/api/orders/:id', auth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [orders] = await pool.query(
      `SELECT o.*, ub.name AS buyer_name, us.name AS seller_name, p.upi_id, p.upi_ref
       FROM orders o
       JOIN users ub ON ub.id = o.buyer_id
       JOIN users us ON us.id = o.seller_id
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.id = ? AND (o.buyer_id = ? OR o.seller_id = ?)`,
      [id, req.userId, req.userId]
    );
    if (!orders.length) return res.status(404).json({ error: 'Order not found.' });
    const [items] = await pool.query('SELECT * FROM order_items WHERE order_id = ?', [id]);
    orders[0].items = items;
    res.json({ order: orders[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load order details' });
  }
});

app.get('/api/seller/orders', auth, requireSeller, async (req, res) => {
  try {
    const [orders] = await pool.query(
      `SELECT o.*, u.name AS buyer_name, u.usn AS buyer_usn, p.upi_ref
       FROM orders o
       JOIN users u ON u.id = o.buyer_id
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.seller_id = ?
       ORDER BY o.created_at DESC, o.id DESC`,
      [req.userId]
    );
    for (const o of orders) {
      const [items] = await pool.query('SELECT * FROM order_items WHERE order_id = ?', [o.id]);
      o.items = items;
    }
    res.json({ orders });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load seller orders' });
  }
});

app.post('/api/seller/orders/:id/verify-payment', auth, requireSeller, async (req, res) => {
  const id = Number(req.params.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[order]] = await conn.query('SELECT * FROM orders WHERE id = ? AND seller_id = ? FOR UPDATE', [id, req.userId]);
    if (!order) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found.' });
    }
    await conn.query("UPDATE orders SET payment_status = 'Paid', order_status = 'Completed' WHERE id = ?", [id]);
    await conn.query("UPDATE payments SET status = 'Paid' WHERE order_id = ?", [id]);
    await conn.commit();
    res.json({ message: 'Payment confirmed and order completed.' });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to update order payment status' });
  } finally {
    conn.release();
  }
});

// ============================================================
// STUDENT TUTORS & OFFLINE TUTORING ROUTES
// ============================================================
app.get('/api/tutors', async (req, res) => {
  try {
    const { search, dept, semester, subject } = req.query;
    let sql = `
      SELECT t.*, u.name, u.usn, u.dept, u.semester, u.email
      FROM tutors t
      JOIN users u ON u.id = t.user_id
      WHERE t.is_active = 1 AND u.is_tutor = 1
    `;
    const params = [];
    if (dept && dept !== 'All') {
      sql += ` AND u.dept = ?`;
      params.push(dept);
    }
    if (semester && semester !== 'All') {
      sql += ` AND u.semester = ?`;
      params.push(Number(semester));
    }
    if (subject && subject.trim()) {
      sql += ` AND EXISTS (SELECT 1 FROM tutor_subjects ts WHERE ts.tutor_id = t.id AND ts.subject_name LIKE ?)`;
      params.push(`%${subject.trim()}%`);
    }
    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      sql += ` AND (u.name LIKE ? OR t.bio LIKE ? OR EXISTS (SELECT 1 FROM tutor_subjects ts2 WHERE ts2.tutor_id = t.id AND ts2.subject_name LIKE ?))`;
      params.push(q, q, q);
    }
    sql += ` ORDER BY t.created_at DESC`;

    const [tutors] = await pool.query(sql, params);
    for (const t of tutors) {
      const [subjs] = await pool.query('SELECT subject_name FROM tutor_subjects WHERE tutor_id = ?', [t.id]);
      const [avail] = await pool.query('SELECT id, day_of_week, time_slot FROM tutor_availability WHERE tutor_id = ? AND is_available = 1', [t.id]);
      const [[nc]] = await pool.query('SELECT COUNT(*) AS cnt FROM tutor_notes WHERE tutor_id = ?', [t.id]);
      t.subjects = subjs.map((s) => s.subject_name);
      t.availability = avail;
      t.notesCount = nc.cnt;
    }
    res.json({ tutors });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load tutors' });
  }
});

app.get('/api/tutors/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [rows] = await pool.query(
      `SELECT t.*, u.name, u.usn, u.dept, u.semester, u.email
       FROM tutors t JOIN users u ON u.id = t.user_id WHERE t.id = ? AND t.is_active = 1`,
      [id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Tutor not found' });
    const tutor = rows[0];
    const [subjs] = await pool.query('SELECT subject_name FROM tutor_subjects WHERE tutor_id = ?', [id]);
    const [avail] = await pool.query('SELECT id, day_of_week, time_slot FROM tutor_availability WHERE tutor_id = ? AND is_available = 1', [id]);
    const [notes] = await pool.query('SELECT id, title, subject, description, file_name, file_size, created_at FROM tutor_notes WHERE tutor_id = ? ORDER BY created_at DESC', [id]);
    tutor.subjects = subjs.map((s) => s.subject_name);
    tutor.availability = avail;
    tutor.notes = notes;
    res.json({ tutor });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load tutor details' });
  }
});

app.get('/api/tutor/notes', async (req, res) => {
  try {
    const { search, subject } = req.query;
    let sql = `
      SELECT n.id, n.tutor_id, n.title, n.subject, n.description, n.file_name, n.file_size, n.created_at,
             u.name AS tutor_name, u.dept AS tutor_dept, u.semester AS tutor_semester
      FROM tutor_notes n
      JOIN tutors t ON t.id = n.tutor_id
      JOIN users u ON u.id = t.user_id
      WHERE t.is_active = 1
    `;
    const params = [];
    if (subject && subject.trim()) {
      sql += ` AND n.subject LIKE ?`;
      params.push(`%${subject.trim()}%`);
    }
    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      sql += ` AND (n.title LIKE ? OR n.subject LIKE ? OR n.description LIKE ? OR u.name LIKE ?)`;
      params.push(q, q, q, q);
    }
    sql += ` ORDER BY n.created_at DESC`;
    const [notes] = await pool.query(sql, params);
    res.json({ notes });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load published notes' });
  }
});

app.get('/api/tutor/notes/:id/download', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [rows] = await pool.query('SELECT * FROM tutor_notes WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Note not found.' });
    const fullPath = path.join(NOTES_DIR, path.basename(rows[0].file_path));
    if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'PDF file missing on server.' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${rows[0].file_name}"`);
    fs.createReadStream(fullPath).pipe(res);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to download note' });
  }
});

app.get('/api/tutor/dashboard', auth, requireTutor, async (req, res) => {
  try {
    const [[tutor]] = await pool.query(
      `SELECT t.*, u.name, u.usn, u.dept, u.semester, u.email
       FROM tutors t JOIN users u ON u.id = t.user_id WHERE t.user_id = ?`,
      [req.userId]
    );
    if (!tutor) return res.status(404).json({ error: 'Tutor profile not found.' });

    const [subjs] = await pool.query('SELECT subject_name FROM tutor_subjects WHERE tutor_id = ?', [tutor.id]);
    const [avail] = await pool.query('SELECT id, day_of_week, time_slot FROM tutor_availability WHERE tutor_id = ? AND is_available = 1', [tutor.id]);
    const [notes] = await pool.query('SELECT * FROM tutor_notes WHERE tutor_id = ? ORDER BY created_at DESC', [tutor.id]);
    const [bookings] = await pool.query(
      `SELECT tb.*, u.name AS student_name, u.usn AS student_usn, u.dept AS student_dept, u.semester AS student_semester
       FROM tutor_bookings tb
       JOIN users u ON u.id = tb.student_id
       WHERE tb.tutor_id = ?
       ORDER BY tb.session_date ASC, tb.created_at DESC`,
      [tutor.id]
    );

    const [earningsRows] = await pool.query(
      `SELECT COALESCE(SUM(tokens_paid), 0) AS total
       FROM tutor_bookings WHERE tutor_id = ? AND status IN ('Pending', 'Accepted', 'Completed')`,
      [tutor.id]
    );

    const [recentTx] = await pool.query(
      `SELECT * FROM token_transactions
       WHERE user_id = ? AND reference_type IN ('tutor_booking', 'tutor_refund')
       ORDER BY created_at DESC LIMIT 20`,
      [req.userId]
    );

    tutor.subjects = subjs.map((s) => s.subject_name);
    tutor.availability = avail;

    res.json({
      tutor,
      notes,
      bookings,
      recentTransactions: recentTx,
      stats: {
        totalNotes: notes.length,
        totalBookings: bookings.length,
        upcomingSessions: bookings.filter((b) => b.status === 'Accepted').length,
        pendingRequests: bookings.filter((b) => b.status === 'Pending').length,
        completedSessions: bookings.filter((b) => b.status === 'Completed').length,
        tokenEarnings: Number(earningsRows[0].total || 0)
      }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load tutor dashboard' });
  }
});

app.put('/api/tutor/profile', auth, requireTutor, async (req, res) => {
  const err = checkTutorPayload(req.body || {});
  if (err) return res.status(400).json({ error: err });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await saveTutorDetails(conn, req.userId, req.body);
    await conn.commit();
    res.json({ message: 'Tutor profile updated successfully.' });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to update tutor profile' });
  } finally {
    conn.release();
  }
});

app.post('/api/tutor/notes', auth, requireTutor, uploadPdf.single('pdf'), async (req, res) => {
  try {
    const { title, subject, description } = req.body || {};
    if (!String(title || '').trim() || !String(subject || '').trim()) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Title and subject are required.' });
    }
    if (!req.file) return res.status(400).json({ error: 'Please upload a PDF file.' });

    const [[tutor]] = await pool.query('SELECT id FROM tutors WHERE user_id = ?', [req.userId]);
    if (!tutor) return res.status(404).json({ error: 'Tutor profile not found.' });

    const [ins] = await pool.query(
      `INSERT INTO tutor_notes (tutor_id, title, subject, description, file_name, file_path, file_size)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [tutor.id, title.trim(), subject.trim(), String(description || '').trim() || null, req.file.originalname, req.file.filename, req.file.size]
    );
    const [[note]] = await pool.query('SELECT * FROM tutor_notes WHERE id = ?', [ins.insertId]);
    res.status(201).json({ note });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || 'Failed to upload note' });
  }
});

app.put('/api/tutor/notes/:id', auth, requireTutor, async (req, res) => {
  try {
    const noteId = Number(req.params.id);
    const { title, subject, description } = req.body || {};
    if (!String(title || '').trim() || !String(subject || '').trim()) {
      return res.status(400).json({ error: 'Title and subject are required.' });
    }
    const [[note]] = await pool.query(
      `SELECT n.* FROM tutor_notes n JOIN tutors t ON t.id = n.tutor_id WHERE n.id = ? AND t.user_id = ?`,
      [noteId, req.userId]
    );
    if (!note) return res.status(404).json({ error: 'Note not found or unauthorized.' });

    await pool.query(
      'UPDATE tutor_notes SET title = ?, subject = ?, description = ? WHERE id = ?',
      [title.trim(), subject.trim(), String(description || '').trim() || null, noteId]
    );
    const [[updated]] = await pool.query('SELECT * FROM tutor_notes WHERE id = ?', [noteId]);
    res.json({ note: updated });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to update note' });
  }
});

app.delete('/api/tutor/notes/:id', auth, requireTutor, async (req, res) => {
  try {
    const noteId = Number(req.params.id);
    const [[note]] = await pool.query(
      `SELECT n.* FROM tutor_notes n JOIN tutors t ON t.id = n.tutor_id WHERE n.id = ? AND t.user_id = ?`,
      [noteId, req.userId]
    );
    if (!note) return res.status(404).json({ error: 'Note not found or unauthorized.' });

    await pool.query('DELETE FROM tutor_notes WHERE id = ?', [noteId]);
    const fullPath = path.join(NOTES_DIR, path.basename(note.file_path));
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    res.json({ deleted: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to delete note' });
  }
});

// ============================================================
// TUTOR BOOKING ROUTES (Tokens ONLY, Conflict-Free)
// ============================================================
app.get('/api/tutors/:id/slots', async (req, res) => {
  try {
    const tutorId = Number(req.params.id);
    const date = req.query.date;
    const [slots] = await pool.query(
      'SELECT id, day_of_week, time_slot FROM tutor_availability WHERE tutor_id = ? AND is_available = 1',
      [tutorId]
    );
    let bookedIds = new Set();
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [booked] = await pool.query(
        `SELECT availability_id FROM tutor_bookings
         WHERE tutor_id = ? AND session_date = ? AND status IN ('Pending', 'Accepted')`,
        [tutorId, date]
      );
      bookedIds = new Set(booked.map((b) => b.availability_id));
    }
    res.json({
      slots: slots.map((s) => ({ ...s, isBooked: bookedIds.has(s.id) }))
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load slots' });
  }
});

app.post('/api/tutor-bookings', auth, async (req, res) => {
  const { tutorId, availabilityId, subject, sessionDate, idempotencyKey } = req.body || {};
  const tId = Number(tutorId);
  const aId = Number(availabilityId);
  const cleanSubj = String(subject || '').trim();
  if (!Number.isInteger(tId) || !Number.isInteger(aId) || !cleanSubj || !/^\d{4}-\d{2}-\d{2}$/.test(sessionDate || '')) {
    return res.status(400).json({ error: 'Tutor, subject, session date, and time slot are required.' });
  }
  const today = new Date().toISOString().slice(0, 10);
  if (sessionDate < today) return res.status(400).json({ error: 'Session date cannot be in the past.' });

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (idempotencyKey) {
      const [dup] = await conn.query('SELECT id FROM tutor_bookings WHERE idempotency_key = ?', [String(idempotencyKey)]);
      if (dup.length) {
        await conn.rollback();
        return res.status(409).json({ error: 'Duplicate booking request.' });
      }
    }

    const [[tutor]] = await conn.query(
      `SELECT t.*, u.name AS tutor_name FROM tutors t JOIN users u ON u.id = t.user_id WHERE t.id = ? AND t.is_active = 1 FOR UPDATE`,
      [tId]
    );
    if (!tutor) {
      await conn.rollback();
      return res.status(404).json({ error: 'Tutor not found.' });
    }
    if (tutor.user_id === req.userId) {
      await conn.rollback();
      return res.status(400).json({ error: 'You cannot book a tutoring session with yourself.' });
    }

    const [[slot]] = await conn.query(
      'SELECT * FROM tutor_availability WHERE id = ? AND tutor_id = ? AND is_available = 1 FOR UPDATE',
      [aId, tId]
    );
    if (!slot) {
      await conn.rollback();
      return res.status(400).json({ error: 'Selected time slot is unavailable.' });
    }

    const [conflict] = await conn.query(
      `SELECT id FROM tutor_bookings
       WHERE tutor_id = ? AND availability_id = ? AND session_date = ? AND status IN ('Pending', 'Accepted') FOR UPDATE`,
      [tId, aId, sessionDate]
    );
    if (conflict.length) {
      await conn.rollback();
      return res.status(409).json({ error: 'This time slot is already booked for the selected date. Please choose another slot.' });
    }

    await ensureWallet(conn, req.userId);
    await ensureWallet(conn, tutor.user_id);

    const firstId = Math.min(req.userId, tutor.user_id);
    const secondId = Math.max(req.userId, tutor.user_id);
    await conn.query('SELECT * FROM wallets WHERE user_id IN (?, ?) ORDER BY user_id FOR UPDATE', [firstId, secondId]);

    const [[studentW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [req.userId]);
    const [[tutorW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [tutor.user_id]);
    const cost = tutor.tokens_per_session;

    if (studentW.balance < cost) {
      await conn.rollback();
      return res.status(400).json({
        error: `Insufficient token balance. You need ${cost} tokens, but have ${studentW.balance} tokens.`
      });
    }

    const newStudentBal = studentW.balance - cost;
    const newTutorBal = tutorW.balance + cost;

    await conn.query('UPDATE wallets SET balance = ?, total_spent = total_spent + ? WHERE user_id = ?', [newStudentBal, cost, req.userId]);
    await conn.query('UPDATE wallets SET balance = ?, total_received = total_received + ? WHERE user_id = ?', [newTutorBal, cost, tutor.user_id]);

    const [bookRes] = await conn.query(
      `INSERT INTO tutor_bookings
       (tutor_id, student_id, availability_id, subject, session_date, day_of_week, time_slot, location, tokens_paid, status, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)`,
      [tId, req.userId, aId, cleanSubj, sessionDate, slot.day_of_week, slot.time_slot, tutor.preferred_location, cost, idempotencyKey || null]
    );
    const bookingId = bookRes.insertId;

    await conn.query(
      `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id, idempotency_key)
       VALUES (?, 'debit', ?, ?, ?, 'tutor_booking', ?, ?)`,
      [req.userId, cost, newStudentBal, `Tutoring session (${cleanSubj}) with ${tutor.tutor_name}`, bookingId, idempotencyKey ? `${idempotencyKey}:tbd` : null]
    );
    await conn.query(
      `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id, idempotency_key)
       VALUES (?, 'credit', ?, ?, ?, 'tutor_booking', ?, ?)`,
      [tutor.user_id, cost, newTutorBal, `Tutoring booking (${cleanSubj}) from ${req.user.name}`, bookingId, idempotencyKey ? `${idempotencyKey}:tbc` : null]
    );

    await conn.commit();
    res.status(201).json({
      bookingId,
      tokensPaid: cost,
      balance: newStudentBal,
      message: 'Offline tutoring session booked! Waiting for tutor confirmation.'
    });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to book tutoring session' });
  } finally {
    conn.release();
  }
});

app.get('/api/tutor-bookings/my', auth, async (req, res) => {
  try {
    const [bookings] = await pool.query(
      `SELECT tb.*, u.name AS tutor_name, u.usn AS tutor_usn, u.dept AS tutor_dept
       FROM tutor_bookings tb
       JOIN tutors t ON t.id = tb.tutor_id
       JOIN users u ON u.id = t.user_id
       WHERE tb.student_id = ?
       ORDER BY tb.session_date DESC, tb.created_at DESC`,
      [req.userId]
    );
    res.json({ bookings });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load tutoring bookings' });
  }
});

app.post('/api/tutor-bookings/:id/accept', auth, requireTutor, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [[booking]] = await pool.query(
      `SELECT tb.* FROM tutor_bookings tb JOIN tutors t ON t.id = tb.tutor_id WHERE tb.id = ? AND t.user_id = ?`,
      [id, req.userId]
    );
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.status !== 'Pending') return res.status(400).json({ error: 'Only pending bookings can be accepted.' });
    await pool.query("UPDATE tutor_bookings SET status = 'Accepted' WHERE id = ?", [id]);
    res.json({ message: 'Session request accepted.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to accept booking' });
  }
});

async function refundTutorBooking(conn, booking, newStatus, reasonPrefix) {
  const [[tutor]] = await conn.query('SELECT user_id FROM tutors WHERE id = ?', [booking.tutor_id]);
  const firstId = Math.min(booking.student_id, tutor.user_id);
  const secondId = Math.max(booking.student_id, tutor.user_id);
  await conn.query('SELECT * FROM wallets WHERE user_id IN (?, ?) ORDER BY user_id FOR UPDATE', [firstId, secondId]);

  const [[studentW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [booking.student_id]);
  const [[tutorW]] = await conn.query('SELECT * FROM wallets WHERE user_id = ?', [tutor.user_id]);
  const amt = booking.tokens_paid;

  // Refund tokens from tutor back to student
  if (tutorW.balance >= amt) {
    const newTutorBal = tutorW.balance - amt;
    const newStudentBal = studentW.balance + amt;
    await conn.query('UPDATE wallets SET balance = ?, total_spent = total_spent + ? WHERE user_id = ?', [newTutorBal, amt, tutor.user_id]);
    await conn.query('UPDATE wallets SET balance = ?, total_received = total_received + ? WHERE user_id = ?', [newStudentBal, amt, booking.student_id]);

    await conn.query(
      `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id)
       VALUES (?, 'debit', ?, ?, ?, 'tutor_refund', ?)`,
      [tutor.user_id, amt, newTutorBal, `${reasonPrefix} refund for booking #${booking.id}`, booking.id]
    );
    await conn.query(
      `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id)
       VALUES (?, 'credit', ?, ?, ?, 'tutor_refund', ?)`,
      [booking.student_id, amt, newStudentBal, `${reasonPrefix} refund for booking #${booking.id}`, booking.id]
    );
  }
  await conn.query('UPDATE tutor_bookings SET status = ? WHERE id = ?', [newStatus, booking.id]);
}

app.post('/api/tutor-bookings/:id/reject', auth, requireTutor, async (req, res) => {
  const id = Number(req.params.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[booking]] = await conn.query(
      `SELECT tb.* FROM tutor_bookings tb JOIN tutors t ON t.id = tb.tutor_id WHERE tb.id = ? AND t.user_id = ? FOR UPDATE`,
      [id, req.userId]
    );
    if (!booking) {
      await conn.rollback();
      return res.status(404).json({ error: 'Booking not found.' });
    }
    if (booking.status !== 'Pending') {
      await conn.rollback();
      return res.status(400).json({ error: 'Only pending bookings can be rejected.' });
    }
    await refundTutorBooking(conn, booking, 'Rejected', 'Tutor rejected');
    await conn.commit();
    res.json({ message: 'Session request rejected and tokens refunded to student.' });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to reject booking' });
  } finally {
    conn.release();
  }
});

app.post('/api/tutor-bookings/:id/cancel', auth, async (req, res) => {
  const id = Number(req.params.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[booking]] = await conn.query(
      'SELECT * FROM tutor_bookings WHERE id = ? AND student_id = ? FOR UPDATE',
      [id, req.userId]
    );
    if (!booking) {
      await conn.rollback();
      return res.status(404).json({ error: 'Booking not found.' });
    }
    if (booking.status !== 'Pending') {
      await conn.rollback();
      return res.status(400).json({ error: 'Only pending bookings can be cancelled.' });
    }
    await refundTutorBooking(conn, booking, 'Cancelled', 'Student cancelled');
    await conn.commit();
    res.json({ message: 'Booking cancelled and tokens refunded.' });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Failed to cancel booking' });
  } finally {
    conn.release();
  }
});

app.post('/api/tutor-bookings/:id/complete', auth, requireTutor, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [[booking]] = await pool.query(
      `SELECT tb.* FROM tutor_bookings tb JOIN tutors t ON t.id = tb.tutor_id WHERE tb.id = ? AND t.user_id = ?`,
      [id, req.userId]
    );
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.status !== 'Accepted') return res.status(400).json({ error: 'Only accepted sessions can be marked completed.' });
    await pool.query("UPDATE tutor_bookings SET status = 'Completed' WHERE id = ?", [id]);
    res.json({ message: 'Session marked as completed.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to complete session' });
  }
});

// Error handler for multer & unexpected errors
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError || err) {
    return res.status(400).json({ error: err.message || 'Upload error' });
  }
  next();
});

// ---------- start ----------
const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`SwapX running at http://localhost:${PORT}`);
  try {
    await pool.query('SELECT 1');
    console.log('MySQL connected.');
  } catch (e) {
    console.error('MySQL connection FAILED:', e.code, e.message);
    console.error('Check Wamp/MySQL is running and DB_* values in .env (and run `npm run migrate`).');
  }
});
