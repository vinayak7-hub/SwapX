const bcrypt = require('bcryptjs');
const { getPool, withTransaction } = require('../config/database');
const { AppError } = require('../middleware/errorMiddleware');
const { signToken } = require('../middleware/authMiddleware');
const { validateEmail, requireNonEmptyString } = require('../utils/validationUtils');
const { ensureWalletExists } = require('./walletService');

const ALLOWED_PUBLIC_ROLES = ['buyer', 'seller', 'tutor'];

async function registerUser({ name, email, password, role = 'buyer', usn = null }) {
  const validName = requireNonEmptyString(name, 'name', 120);
  const validEmail = validateEmail(email);
  const validPassword = requireNonEmptyString(password, 'password', 128);
  if (validPassword.length < 6) {
    throw new AppError('Password must be at least 6 characters', 400);
  }

  const normalizedRole = String(role).toLowerCase();
  if (!ALLOWED_PUBLIC_ROLES.includes(normalizedRole)) {
    throw new AppError('Role must be buyer, seller, or tutor', 400);
  }

  const passwordHash = await bcrypt.hash(validPassword, 10);

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT user_id FROM users WHERE email = ?`,
      [validEmail]
    );
    if (existing.length > 0) {
      throw new AppError('An account with this email already exists', 409);
    }

    const [insertRes] = await conn.execute(
      `INSERT INTO users (name, email, password_hash, role, usn) VALUES (?, ?, ?, ?, ?)`,
      [validName, validEmail, passwordHash, normalizedRole, usn ? String(usn).trim() : null]
    );

    const userId = insertRes.insertId;
    await ensureWalletExists(conn, userId);

    const user = {
      user_id: userId,
      name: validName,
      email: validEmail,
      role: normalizedRole,
      usn: usn ? String(usn).trim() : null
    };

    return {
      user,
      token: signToken(user)
    };
  });
}

async function loginUser({ email, password }) {
  const validEmail = validateEmail(email);
  const validPassword = requireNonEmptyString(password, 'password', 128);
  const pool = getPool();

  const [rows] = await pool.execute(
    `SELECT user_id, name, email, password_hash, role, usn, is_active
     FROM users WHERE email = ?`,
    [validEmail]
  );

  if (!rows.length) {
    throw new AppError('Invalid email or password', 401);
  }

  const user = rows[0];
  if (!user.is_active) {
    throw new AppError('Account is disabled', 403);
  }

  const ok = await bcrypt.compare(validPassword, user.password_hash);
  if (!ok) {
    throw new AppError('Invalid email or password', 401);
  }

  await ensureWalletExists(pool, user.user_id);

  const safeUser = {
    user_id: user.user_id,
    name: user.name,
    email: user.email,
    role: user.role,
    usn: user.usn
  };

  return {
    user: safeUser,
    token: signToken(safeUser)
  };
}

async function getProfile(userId) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT user_id, name, email, role, usn, created_at FROM users WHERE user_id = ?`,
    [userId]
  );
  if (!rows.length) {
    throw new AppError('User not found', 404);
  }
  return rows[0];
}

module.exports = {
  registerUser,
  loginUser,
  getProfile
};
