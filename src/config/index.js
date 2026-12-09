const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// Check if we are running in production or development
const nodeEnv = process.env.NODE_ENV || 'development';

// Load corresponding environment file
const envFile = nodeEnv === 'production' ? '.env.production' : '.env.development';
let envPath = path.resolve(process.cwd(), envFile);
if (!fs.existsSync(envPath)) {
  envPath = path.resolve(__dirname, '../../', envFile);
}

if (fs.existsSync(envPath)) {
  console.log(`[Backend Config] Loading configurations from: ${envFile}`);
  dotenv.config({ path: envPath });
} else {
  console.log(`[Backend Config] ${envFile} not found. Falling back to standard .env`);
  const standardEnv = path.resolve(__dirname, '../../.env');
  if (fs.existsSync(standardEnv)) {
    dotenv.config({ path: standardEnv });
  } else {
    dotenv.config();
  }
}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: process.env.PORT || 3000,
  firebase: {
    serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './src/config/serviceAccountKey.json',
    databaseURL: process.env.FIREBASE_DATABASE_URL,
  },
  razorpay: {
    key_id: (() => {
      const val = (process.env.NODE_ENV === 'production')
        ? (process.env.RAZORPAY_LIVE_KEY_ID || process.env.RAZORPAY_KEY_ID)
        : (process.env.RAZORPAY_TEST_KEY_ID || process.env.RAZORPAY_KEY_ID);
      return val ? val.replace(/['"]/g, '').trim() : undefined;
    })(),
    key_secret: (() => {
      const val = (process.env.NODE_ENV === 'production')
        ? (process.env.RAZORPAY_LIVE_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET)
        : (process.env.RAZORPAY_TEST_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET);
      return val ? val.replace(/['"]/g, '').trim() : undefined;
    })(),
  },
  email: {
    service: (process.env.EMAIL_SERVICE || (nodeEnv === 'production' ? 'gmail' : 'smtp')).replace(/['"]/g, '').trim(),
    host: (process.env.EMAIL_HOST || 'smtp.ethereal.email').replace(/['"]/g, '').trim(),
    port: Number(process.env.EMAIL_PORT) || 587,
    secure: process.env.EMAIL_SECURE === 'true', // true for 465, false for other ports
    user: process.env.EMAIL_USER ? process.env.EMAIL_USER.replace(/['"]/g, '').trim() : (nodeEnv === 'production' ? undefined : 'eliseo.schumm@ethereal.email'),
    pass: process.env.EMAIL_PASS ? process.env.EMAIL_PASS.replace(/['"]/g, '').trim() : (nodeEnv === 'production' ? undefined : 'S8733221'),
    from: process.env.EMAIL_FROM ? process.env.EMAIL_FROM.trim() : undefined,
  },
  fcm: {
    // FCM configs if needed separately, usually handled by firebase-admin
  },
};

module.exports = config;
