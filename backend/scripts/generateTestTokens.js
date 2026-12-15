const path = require('path');
const jwt = require('jsonwebtoken');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const secret = process.env.JWT_SECRET;

if (!secret) {
  console.error('Error: JWT_SECRET is not set. Copy backend/.env.example to backend/.env first.');
  process.exit(1);
}

const sellerPayload = {
  usn: '01FE23BCS001',
  name: 'Aarav Sharma',
  email: '01fe23bcs001@kletech.ac.in',
};

const buyerPayload = {
  usn: '01FE23BCS002',
  name: 'Diya Kulkarni',
  email: '01fe23bcs002@kletech.ac.in',
};

const sellerToken = jwt.sign(sellerPayload, secret, { expiresIn: '7d' });
const buyerToken = jwt.sign(buyerPayload, secret, { expiresIn: '7d' });

console.log('=== SwapX Local Test JWTs (valid for 7 days) ===\n');
console.log('SELLER (01FE23BCS001):');
console.log(`${sellerToken}\n`);
console.log('BUYER (01FE23BCS002):');
console.log(`${buyerToken}\n`);
console.log('Use in HTTP header as: Authorization: Bearer <token>');
