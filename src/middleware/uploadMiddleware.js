import multer from 'multer';
import path from 'path';
import fs from 'fs';

// Ensure uploads directories exist
const avatarDir = 'public/uploads/avatars';
const resumeDir = 'public/uploads/resumes';

if (!fs.existsSync(avatarDir)) {
  fs.mkdirSync(avatarDir, { recursive: true });
}
if (!fs.existsSync(resumeDir)) {
  fs.mkdirSync(resumeDir, { recursive: true });
}

export const uploadAvatar = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPG, PNG, WebP) are allowed for avatar'));
    }
  },
}).single('avatar');

export const uploadResume = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const allowed = ['.pdf', '.doc', '.docx', '.txt'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (
      allowed.includes(ext) ||
      file.mimetype.includes('pdf') ||
      file.mimetype.includes('word')
    ) {
      cb(null, true);
    } else {
      cb(
        new Error(
          'Only PDF, DOC, DOCX, or TXT documents are allowed for resume'
        )
      );
    }
  },
}).single('resume');
