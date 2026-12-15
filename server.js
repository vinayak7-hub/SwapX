require('dotenv').config();
const express = require('express');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('./db');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- validation ----------
const EMAIL_RE = /^[^\s@]+@kletech\.ac\.in$/i;
const USN_RE = /^[A-Z0-9]{10,12}$/;
const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
const DEPTS = ['CSE', 'ECE', 'EEE', 'ME', 'CV', 'BT', 'Other'];

function validDob(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return d < new Date() && d.getUTCFullYear() >= 1950;
}

function checkSignup(b) {
  if (!['buyer', 'seller'].includes(b.role)) return 'Invalid role';
  if (!EMAIL_RE.test((b.email || '').trim())) return 'Use your college email ending in @kletech.ac.in';
  if (!(b.name || '').trim()) return 'Name is required';
  if (!USN_RE.test((b.usn || '').trim().toUpperCase())) return 'Enter a valid USN (10-12 letters/digits)';
  const sem = Number(b.semester);
  if (!Number.isInteger(sem) || sem < 1 || sem > 8) return 'Select a semester (1-8)';
  if (!DEPTS.includes(b.dept)) return 'Select a department';
  if (!validDob(b.dob)) return 'Enter a valid date of birth';
  if (!b.password || b.password.length < 8) return 'Password must be at least 8 characters';
  if (b.role === 'seller' && !UPI_RE.test((b.upi_id || '').trim())) return 'Enter a valid UPI ID (like name@bank)';
  return null;
}

// ---------- helpers ----------
const makeToken = (id) => jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '7d' });

function publicUser(u) {
  return {
    id: u.id, usn: u.usn, name: u.name, email: u.email,
    semester: u.semester, dept: u.dept, dob: u.dob,
    isBuyer: !!u.is_buyer, isSeller: !!u.is_seller, upiId: u.upi_id
  };
}

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  try {
    req.userId = jwt.verify(token, process.env.JWT_SECRET).id;
    next();
  } catch {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
}

// ---------- routes ----------
// SIGNUP (new person, picks buyer or seller)
app.post('/api/signup', async (req, res) => {
  try {
    const b = req.body || {};
    const err = checkSignup(b);
    if (err) return res.status(400).json({ error: err });

    const usn = b.usn.trim().toUpperCase();
    const email = b.email.trim().toLowerCase();

    const [dupe] = await pool.query('SELECT usn, email FROM users WHERE usn = ? OR email = ?', [usn, email]);
    if (dupe.length) {
      const msg = dupe[0].usn === usn
        ? 'This USN is already registered. Log in instead (you can add the other role after logging in).'
        : 'This email is already registered.';
      return res.status(409).json({ error: msg });
    }

    const hash = await bcrypt.hash(b.password, 10);
    const [r] = await pool.query(
      `INSERT INTO users (usn, email, name, semester, dept, dob, password_hash, is_buyer, is_seller, upi_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [usn, email, b.name.trim(), Number(b.semester), b.dept, b.dob, hash,
       b.role === 'buyer' ? 1 : 0, b.role === 'seller' ? 1 : 0,
       b.role === 'seller' ? b.upi_id.trim() : null]
    );
    const [rows] = await pool.query('SELECT * FROM users WHERE id = ?', [r.insertId]);
    res.status(201).json({ token: makeToken(r.insertId), user: publicUser(rows[0]) });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'USN or email already registered.' });
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// LOGIN (USN + password, with the role the person picked)
// If the password is right but the person has no account in that role yet,
// we still log them in and tell the frontend (hasRole:false) -> it sends them to signup for that role.
app.post('/api/login', async (req, res) => {
  try {
    const { role, usn, password } = req.body || {};
    if (!['buyer', 'seller'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (!usn || !password) return res.status(400).json({ error: 'Enter your USN and password' });

    const [rows] = await pool.query('SELECT * FROM users WHERE usn = ?', [usn.trim().toUpperCase()]);
    const u = rows[0];
    if (!u || !(await bcrypt.compare(password, u.password_hash)))
      return res.status(401).json({ error: 'Invalid USN or password' });

    const hasRole = role === 'seller' ? !!u.is_seller : !!u.is_buyer;
    res.json({ token: makeToken(u.id), user: publicUser(u), hasRole });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// WHO AM I (frontend calls this on every protected page load)
app.get('/api/me', auth, async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM users WHERE id = ?', [req.userId]);
  if (!rows[0]) return res.status(401).json({ error: 'User not found' });
  res.json({ user: publicUser(rows[0]) });
});

// ADD THE OTHER ROLE (logged-in buyer becomes seller, or the reverse)
app.post('/api/add-role', auth, async (req, res) => {
  try {
    const { role, upi_id } = req.body || {};
    if (!['buyer', 'seller'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (role === 'seller' && !UPI_RE.test((upi_id || '').trim()))
      return res.status(400).json({ error: 'Enter a valid UPI ID (like name@bank)' });

    if (role === 'seller')
      await pool.query('UPDATE users SET is_seller = 1, upi_id = ? WHERE id = ?', [upi_id.trim(), req.userId]);
    else
      await pool.query('UPDATE users SET is_buyer = 1 WHERE id = ?', [req.userId]);

    const [rows] = await pool.query('SELECT * FROM users WHERE id = ?', [req.userId]);
    res.json({ user: publicUser(rows[0]) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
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
    console.error('Check Wamp/MySQL is running and DB_* values in .env (and that schema.sql was imported).');
  }
});
