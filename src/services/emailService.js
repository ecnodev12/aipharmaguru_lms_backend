const nodemailer = require('nodemailer');
const config = require('../config');
const fs = require('fs');
const path = require('path');

// Create transporter
// Create transporter
let transporter;

try {
    if (config.email.service && config.email.service !== 'smtp') {
      // Use service (e.g., 'gmail')
      console.log(`Initializing Email Transporter with service: ${config.email.service}`);
      transporter = nodemailer.createTransport({
        service: config.email.service,
        auth: {
          user: config.email.user,
          pass: config.email.pass,
        },
      });
    } else {
      // Use SMTP host/port
      console.log('Initializing Email Transporter with SMTP');
      transporter = nodemailer.createTransport({
        host: config.email.host,
        port: config.email.port,
        secure: config.email.secure, 
        auth: {
          user: config.email.user,
          pass: config.email.pass,
        },
      });
    }
} catch (error) {
    console.error('CRITICAL: Email Transporter Initialization Failed:', error);
    // Continue without email
    transporter = null;
}

/**
 * Send an email using a template
 * @param {string} to - Recipient email
 * @param {string} subject - Email subject
 * @param {string} templateName - Name of the template file (without extension)
 * @param {object} data - Data to inject into the template
 */
const sendEmail = async (to, subject, templateName, data) => {
  try {
    const templatePath = path.join(__dirname, '../templates', `${templateName}.html`);
    
    if (!fs.existsSync(templatePath)) {
      throw new Error(`Template ${templateName} not found`);
    }

    let html = fs.readFileSync(templatePath, 'utf8');

    // Simple template replacement
    // Replaces {{key}} with data[key]
    Object.keys(data).forEach(key => {
      const regex = new RegExp(`{{${key}}}`, 'g');
      html = html.replace(regex, data[key]);
    });

    try {
      if (!transporter) {
        throw new Error('Email transporter is not initialized. Check EMAIL_SERVICE, EMAIL_USER, and EMAIL_PASS.');
      }
      if (!config.email.user || !config.email.pass) {
        throw new Error('Missing EMAIL_USER or EMAIL_PASS configuration.');
      }

      const fromAddress = config.email.from || (config.email.user ? `"Pharma AI Guru" <${config.email.user}>` : '"Pharma AI Guru" <info@pharmaaiguru.com>');
      const info = await transporter.sendMail({
        from: fromAddress,
        to,
        subject,
        html,
      });

      console.log('Message sent: %s (to: %s)', info.messageId, to);
      return info;
    } catch (sendError) {
      const isDev = (config.env || process.env.NODE_ENV) === 'development';
      if (isDev && (sendError.code === 'ECONNREFUSED' || sendError.code === 'EAUTH')) {
        console.warn('⚠️ Email sending failed (Connection/Auth Error) in development. Simulating successful email send.');
        return { messageId: 'mock-id-' + Date.now() };
      }
      console.error('❌ [emailService] SMTP send failed:', {
        code: sendError.code,
        responseCode: sendError.responseCode,
        message: sendError.message,
        to,
        service: config.email.service,
        user: config.email.user
      });
      throw sendError;
    }
  } catch (error) {
    console.error('Error in sendEmail service:', error);
    // Don't throw for dev environment to avoid breaking flow
    if ((config.env || process.env.NODE_ENV) === 'development') {
        return { messageId: 'mock-error-id' };
    }
    throw error;
  }
};

const verifyTransporter = async () => {
  if (!transporter) {
    return { ok: false, error: 'Transporter not initialized', service: config.email.service, user: config.email.user || null };
  }
  if (!config.email.user || !config.email.pass) {
    return { ok: false, error: 'Missing EMAIL_USER or EMAIL_PASS', service: config.email.service, user: config.email.user || null };
  }
  try {
    await transporter.verify();
    return { ok: true, service: config.email.service, user: config.email.user };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code, service: config.email.service, user: config.email.user };
  }
};

module.exports = {
  sendEmail,
  verifyTransporter,
};
