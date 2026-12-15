const fs = require('fs');
const path = require('path');
const multer = require('multer');

const uploadsBaseDir = path.resolve(__dirname, '..', 'uploads');
const imagesDir = path.join(uploadsBaseDir, 'images');
const pdfsDir = path.join(uploadsBaseDir, 'pdfs');

fs.mkdirSync(imagesDir, { recursive: true });
fs.mkdirSync(pdfsDir, { recursive: true });

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_PDF_MIMES = new Set(['application/pdf']);
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB per file

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (file.fieldname === 'image') {
      return cb(null, imagesDir);
    }
    if (file.fieldname === 'notesPdf') {
      return cb(null, pdfsDir);
    }
    return cb(new Error(`Unsupported upload field: ${file.fieldname}`));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeBase = path
      .basename(file.originalname, ext)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40) || 'file';
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${safeBase}-${uniqueSuffix}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  if (file.fieldname === 'image') {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new Error('Invalid image type. Allowed types: JPEG, PNG, WEBP.'));
  }

  if (file.fieldname === 'notesPdf') {
    if (ALLOWED_PDF_MIMES.has(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new Error('Invalid notes file type. Only PDF is allowed.'));
  }

  return cb(new Error(`Unsupported upload field: ${file.fieldname}`));
};

const multerUpload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
  },
}).fields([
  { name: 'image', maxCount: 1 },
  { name: 'notesPdf', maxCount: 1 },
]);

const uploadProductFiles = (req, res, next) => {
  multerUpload(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    return next();
  });
};

module.exports = { uploadProductFiles };
