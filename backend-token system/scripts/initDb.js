const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
require('dotenv').config();

async function initDb() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true
  });

  try {
    const schemaPath = path.join(__dirname, '..', 'database', 'schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await connection.query(schemaSql);
    console.log('Database schema initialized successfully.');

    const dbName = process.env.DB_NAME || 'swapx_payments';
    await connection.query(`USE \`${dbName}\``);

    const [existingUsers] = await connection.query('SELECT COUNT(*) AS cnt FROM users');
    if (existingUsers[0].cnt === 0) {
      const passwordHash = await bcrypt.hash('SwapX@2026', 10);

      await connection.query(
        `INSERT INTO users (name, email, password_hash, role, usn) VALUES
         ('Aarav Patil', 'aarav.buyer@kletech.ac.in', ?, 'buyer', '01FE22BCS101'),
         ('Sneha Kulkarni', 'sneha.seller@kletech.ac.in', ?, 'seller', '01FE22BCS102'),
         ('Rohan Deshmukh', 'rohan.tutor@kletech.ac.in', ?, 'tutor', '01FE21BCS045'),
         ('SwapX Admin', 'admin@kletech.ac.in', ?, 'admin', 'ADMIN001')`,
        [passwordHash, passwordHash, passwordHash, passwordHash]
      );

      await connection.query(
        `INSERT INTO jpvm_wallets (user_id, available_balance, locked_balance)
         SELECT user_id, 0, 0 FROM users`
      );

      await connection.query(
        `INSERT INTO user_payment_details (user_id, upi_id, payee_name)
         SELECT user_id, 'sneha.kulkarni@okicici', 'Sneha Kulkarni' FROM users WHERE email = 'sneha.seller@kletech.ac.in'`
      );
      await connection.query(
        `INSERT INTO user_payment_details (user_id, upi_id, payee_name)
         SELECT user_id, 'rohan.tutor@oksbi', 'Rohan Deshmukh' FROM users WHERE email = 'rohan.tutor@kletech.ac.in'`
      );

      await connection.query(
        `INSERT INTO products (seller_id, title, description, price_inr, category, stock)
         SELECT user_id, 'Engineering Graphics Drafter & Kit', 'Complete mini-drafter set in great condition for 1st year KLE Tech students.', 250.00, 'Academics', 3
         FROM users WHERE email = 'sneha.seller@kletech.ac.in'`
      );
      await connection.query(
        `INSERT INTO products (seller_id, title, description, price_inr, category, stock)
         SELECT user_id, 'Casio fx-991EX Scientific Calculator', 'Clean condition, used for 2 semesters.', 500.00, 'Electronics', 2
         FROM users WHERE email = 'sneha.seller@kletech.ac.in'`
      );

      await connection.query(
        `INSERT INTO tutoring_sessions (tutor_id, subject, description, hourly_rate_inr, duration_minutes)
         SELECT user_id, 'Data Structures & Algorithms (C/C++)', '1-on-1 exam prep and lab doubt clearing session.', 100.00, 60
         FROM users WHERE email = 'rohan.tutor@kletech.ac.in'`
      );
      await connection.query(
        `INSERT INTO tutoring_sessions (tutor_id, subject, description, hourly_rate_inr, duration_minutes)
         SELECT user_id, 'Engineering Mathematics III', 'Fourier series, Laplace transforms, and numerical methods.', 150.00, 90
         FROM users WHERE email = 'rohan.tutor@kletech.ac.in'`
      );

      console.log('Sample KLE Tech users, UPI details, products, and tutoring sessions seeded.');
    }
  } finally {
    await connection.end();
  }
}

initDb().catch((err) => {
  console.error('Database initialization failed:', err);
  process.exit(1);
});
