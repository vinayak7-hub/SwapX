const QRCode = require('qrcode');
const { validateUpiId } = require('../utils/validationUtils');

/**
 * Builds a standard NPCI UPI payment URI.
 * Format: upi://pay?pa=<upiId>&pn=<payeeName>&am=<amount>&cu=INR&tr=<ref>&tn=<note>
 */
function buildUpiUri({ upiId, payeeName, amountInr = null, transactionRef = null, note = 'SwapX Payment' }) {
  const validUpi = validateUpiId(upiId);
  const params = new URLSearchParams();
  params.set('pa', validUpi);
  if (payeeName) {
    params.set('pn', String(payeeName).trim());
  }
  if (amountInr !== null && amountInr !== undefined) {
    const num = Number(amountInr);
    if (Number.isFinite(num) && num > 0) {
      params.set('am', num.toFixed(2));
    }
  }
  params.set('cu', 'INR');
  if (transactionRef) {
    params.set('tr', String(transactionRef).trim());
  }
  if (note) {
    params.set('tn', String(note).trim().slice(0, 80));
  }
  return `upi://pay?${params.toString()}`;
}

/**
 * Automatically generates a QR code Data URL from a UPI ID and optional payment metadata.
 */
async function generateUpiQrDataUrl({ upiId, payeeName, amountInr = null, transactionRef = null, note = 'SwapX Payment' }) {
  const upiUri = buildUpiUri({ upiId, payeeName, amountInr, transactionRef, note });
  const qrDataUrl = await QRCode.toDataURL(upiUri, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 280,
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  });

  return {
    upiUri,
    qrDataUrl
  };
}

module.exports = {
  buildUpiUri,
  generateUpiQrDataUrl
};
