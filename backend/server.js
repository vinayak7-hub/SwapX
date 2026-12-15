const path = require('path');
const express = require('express');
const cors = require('cors');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const pool = require('./config/db');
const productRoutes = require('./routes/productRoutes');
const offerRoutes = require('./routes/offerRoutes');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    return res.status(200).json({ status: 'ok', db: 'connected' });
  } catch (err) {
    console.error('Health check DB error:', err.message);
    return res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

app.use('/api/products', productRoutes);
app.use('/api/offers', offerRoutes);

app.use((req, res) => {
  return res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  const status = err.status || 500;
  return res.status(status).json({
    error: err.message || 'Internal server error.',
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`SwapX backend server running on port ${PORT}`);
  });
}

module.exports = app;
