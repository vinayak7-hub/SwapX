require('dotenv').config();
const { createApp } = require('./app');
const { getPool } = require('./config/database');

const PORT = Number(process.env.PORT || 4000);
const app = createApp();

async function start() {
  try {
    const pool = getPool();
    await pool.query('SELECT 1');
    console.log('MySQL connection verified.');
  } catch (err) {
    console.warn('Warning: MySQL connection check failed at startup:', err.message);
    console.warn('Ensure MySQL is running and .env DB_* variables are configured.');
  }

  app.listen(PORT, () => {
    console.log(`SwapX Payment & JPVM Server running at http://localhost:${PORT}`);
  });
}

start();
