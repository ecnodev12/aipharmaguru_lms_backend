const admin = require('../config/firebase');
const db = admin.firestore();
const emailService = require('../services/emailService');

/**
 * Create a new coupon
 * @param {string} code - Coupon code
 * @param {string} type - 'percentage' or 'fixed'
 * @param {number} value - Discount value
 * @param {Date} expiryDate - Expiration date
 * @param {number} maxUses - Maximum number of uses
 */
const createCoupon = async (req, res) => {
  try {
    const { code, type, value, expiryDate, maxUses, allowedCourses, partnerId, partnerName, partnerEmail } = req.body;

    // Basic validation
    if (!code || !type || value === undefined || value === null || value === '') {
      return res.status(400).json({ error: 'Missing required code, type, or value' });
    }

    if (!['percentage', 'fixed'].includes(type)) {
      return res.status(400).json({ error: 'Invalid discount type. Must be percentage or fixed' });
    }

    const numVal = Number(value);
    if (isNaN(numVal) || numVal < 0) {
      return res.status(400).json({ error: 'Discount value must be a valid non-negative number' });
    }

    if (type === 'percentage' && numVal > 100) {
      return res.status(400).json({ error: 'Percentage discount value must be between 0% and 100%' });
    }

    // Standardize to Uppercase
    const upperCode = code.trim().toUpperCase();

    const couponRef = db.collection('coupons').doc(upperCode);
    const doc = await couponRef.get();

    if (doc.exists) {
      return res.status(400).json({ error: 'Coupon code already exists' });
    }

    // Resolve partner details if partnerId is provided
    let resolvedPartnerName = partnerName || null;
    let resolvedPartnerEmail = partnerEmail || null;
    let resolvedOrgName = partnerName || 'Partner';

    if (partnerId) {
      const partnerSnap = await db.collection('partners').doc(partnerId).get();
      if (partnerSnap.exists) {
        const pData = partnerSnap.data();
        resolvedPartnerName = pData.fullName || resolvedPartnerName;
        resolvedPartnerEmail = pData.email || resolvedPartnerEmail;
        resolvedOrgName = pData.organizationName || resolvedPartnerName || 'Partner';
      }
    }

    await couponRef.set({
      code: upperCode,
      type,
      value: numVal,
      expiryDate: expiryDate ? new Date(expiryDate) : null,
      maxUses: maxUses ? Number(maxUses) : null,
      usedCount: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      isActive: true,
      allowedCourses: Array.isArray(allowedCourses) ? allowedCourses : null,
      partnerId: partnerId || null,
      partnerName: resolvedPartnerName,
      partnerEmail: resolvedPartnerEmail,
    });

    // Notify partner via email non-blocking when a partner coupon is created
    if (resolvedPartnerEmail) {
      setImmediate(async () => {
        try {
          let coursesLabel = 'All Published Courses';
          if (Array.isArray(allowedCourses) && allowedCourses.length > 0) {
            const titles = [];
            for (const cId of allowedCourses.slice(0, 10)) {
              const cDoc = await db.collection('courses').doc(cId).get();
              titles.push(cDoc.exists ? (cDoc.data().title || cId) : cId);
            }
            coursesLabel = titles.join(', ') + (allowedCourses.length > 10 ? ` (+${allowedCourses.length - 10} more)` : '');
          }

          const discountLabel = type === 'percentage' ? `${numVal}% OFF` : `₹${numVal} OFF`;
          const maxUsesLabel = maxUses ? `${maxUses} redemptions` : 'Unlimited';
          const expiryLabel = expiryDate ? new Date(expiryDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'No Expiry';

          await emailService.sendEmail(
            resolvedPartnerEmail,
            `New Partner Coupon Assigned: ${upperCode} (${discountLabel})`,
            'partner_coupon_created',
            {
              partnerName: resolvedPartnerName || 'Partner',
              organizationName: resolvedOrgName,
              couponCode: upperCode,
              discountLabel,
              maxUsesLabel,
              expiryLabel,
              coursesLabel,
              portalUrl: 'https://pharmaaiguru.com/partner/dashboard'
            }
          );
        } catch (mailErr) {
          console.error(`[couponController] Failed to send partner coupon email for ${upperCode}:`, mailErr.message);
        }
      });
    }

    res.status(201).json({ message: 'Coupon created successfully', code: upperCode });
  } catch (error) {
    console.error('Error creating coupon:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

/**
 * Validate a coupon
 * @param {string} code - Coupon code
 */
const validateCoupon = async (req, res) => {
  try {
    const { code, userId, courseId } = req.body;

    if (!code) {
      return res.status(200).json({ valid: false, message: 'Coupon code is required' });
    }

    // Force uppercase and trimmed for consistent lookup
    const searchCode = code.trim().toUpperCase();
    const couponRef = db.collection('coupons').doc(searchCode);
    const doc = await couponRef.get();

    if (!doc.exists) {
      return res.status(200).json({ valid: false, message: 'Invalid coupon code' });
    }

    const coupon = doc.data();

    // Check if active
    if (!coupon.isActive) {
      return res.status(400).json({ valid: false, message: 'Coupon is inactive' });
    }

    // Check if linked partner is suspended
    if (coupon.partnerId) {
      const partnerDoc = await db.collection('partners').doc(coupon.partnerId).get();
      if (partnerDoc.exists && partnerDoc.data().status === 'suspended') {
        return res.status(400).json({ valid: false, message: 'This partner coupon is currently inactive' });
      }
    }

    // Check expiry safely (handles Firestore Timestamp, Date object, or ISO string)
    const now = new Date();
    if (coupon.expiryDate) {
      const expiry = coupon.expiryDate?.toDate 
        ? coupon.expiryDate.toDate() 
        : new Date(coupon.expiryDate);
      if (!isNaN(expiry.getTime()) && now > expiry) {
        return res.status(400).json({ valid: false, message: 'Coupon has expired' });
      }
    }

    // Check usage limits (if set)
    if (coupon.maxUses && coupon.usedCount >= coupon.maxUses) {
      return res.status(400).json({ valid: false, message: 'Coupon usage limit reached' });
    }

    // Check course restrictions
    if (coupon.allowedCourses && Array.isArray(coupon.allowedCourses) && coupon.allowedCourses.length > 0) {
      if (!courseId) {
        return res.status(200).json({ valid: false, message: 'This coupon is not valid for this course' });
      }

      const courseIds = (typeof courseId === 'string' ? courseId.split(',') : (Array.isArray(courseId) ? courseId : [courseId]))
        .map(id => String(id).trim())
        .filter(Boolean);
      const isCourseAllowed = courseIds.some(id => coupon.allowedCourses.includes(id));
      if (!isCourseAllowed) {
        return res.status(200).json({ valid: false, message: 'This coupon is not valid for this course' });
      }
    }

    res.status(200).json({
      valid: true,
      message: 'Coupon is valid',
      code: coupon.code || searchCode,
      partnerId: coupon.partnerId || null,
      discount: {
        type: coupon.type,
        value: coupon.value,
      },
    });
  } catch (error) {
    console.error('Error validating coupon:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

/**
 * Get all coupons
 */
const getAllCoupons = async (req, res) => {
  try {
    const snapshot = await db.collection('coupons').orderBy('createdAt', 'desc').get();
    const coupons = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.status(200).json(coupons);
  } catch (error) {
    console.error('Error fetching coupons:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

/**
 * Update a coupon
 * @param {string} code - Coupon code (URL param)
 */
const updateCoupon = async (req, res) => {
  try {
    const { code } = req.params;
    const { type, value, expiryDate, maxUses, isActive, allowedCourses, partnerId, partnerName, partnerEmail } = req.body;

    const couponRef = db.collection('coupons').doc(code);
    const doc = await couponRef.get();

    if (!doc.exists) {
      return res.status(404).json({ error: 'Coupon not found' });
    }

    const resolvedType = type || doc.data().type;
    const resolvedValue = value !== undefined ? Number(value) : doc.data().value;
    if (resolvedType === 'percentage' && (resolvedValue < 0 || resolvedValue > 100)) {
      return res.status(400).json({ error: 'Percentage discount value must be between 0% and 100%' });
    }

    const updates = {};
    if (type) updates.type = type;
    if (value !== undefined) updates.value = Number(value);
    // Allow null to remove expiry
    if (expiryDate !== undefined) updates.expiryDate = expiryDate ? new Date(expiryDate) : null;
    if (maxUses !== undefined) updates.maxUses = maxUses ? Number(maxUses) : null;
    if (isActive !== undefined) updates.isActive = isActive;
    if (allowedCourses !== undefined) updates.allowedCourses = Array.isArray(allowedCourses) ? allowedCourses : null;
    if (partnerId !== undefined) updates.partnerId = partnerId || null;
    if (partnerName !== undefined) updates.partnerName = partnerName || null;
    if (partnerEmail !== undefined) updates.partnerEmail = partnerEmail || null;

    await couponRef.update(updates);

    res.status(200).json({ message: 'Coupon updated successfully' });
  } catch (error) {
    console.error('Error updating coupon:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

/**
 * Delete a coupon
 * @param {string} code - Coupon code (URL param)
 */
const deleteCoupon = async (req, res) => {
  try {
    const { code } = req.params;
    await db.collection('coupons').doc(code).delete();
    res.status(200).json({ message: 'Coupon deleted successfully' });
  } catch (error) {
    console.error('Error deleting coupon:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

module.exports = {
  createCoupon,
  getAllCoupons,
  updateCoupon,
  deleteCoupon,
  validateCoupon,
};
