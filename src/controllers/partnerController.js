const admin = require('../config/firebase');
const db = admin.firestore();
const emailService = require('../services/emailService');

// Create or link a Partner account (admin only) & send onboarding email
const createPartnerAccount = async (req, res) => {
    try {
        const callerSnap = await db.collection('users').doc(req.user.uid).get();
        if (!callerSnap.exists || (callerSnap.data().role || '').trim().toLowerCase() !== 'admin') {
            return res.status(403).json({ error: 'Forbidden: Admin access required' });
        }

        const { fullName, email, password, phone, organizationName, status } = req.body;
        if (!fullName || !email || !organizationName) {
            return res.status(400).json({ error: 'Full name, email, and organization name are required' });
        }

        const normalizedEmail = email.trim().toLowerCase();
        let uid;
        let linkedExisting = false;

        try {
            const existingUser = await admin.auth().getUserByEmail(normalizedEmail);
            uid = existingUser.uid;
            linkedExisting = true;
            if (password && password.length >= 6) {
                await admin.auth().updateUser(uid, {
                    password,
                    displayName: fullName.trim()
                });
            }
        } catch (lookupErr) {
            if (lookupErr.code === 'auth/user-not-found') {
                if (!password || password.length < 6) {
                    return res.status(400).json({ error: 'Password must be at least 6 characters for a new partner account' });
                }
                const newUser = await admin.auth().createUser({
                    email: normalizedEmail,
                    password,
                    displayName: fullName.trim()
                });
                uid = newUser.uid;
            } else {
                throw lookupErr;
            }
        }

        const partnerStatus = status === 'suspended' ? 'suspended' : 'active';
        const userDoc = {
            fullName: fullName.trim(),
            email: normalizedEmail,
            role: 'partner',
            status: partnerStatus,
            phone: (phone || '').trim(),
            organizationName: organizationName.trim(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        const existingUserDoc = await db.collection('users').doc(uid).get();
        if (!existingUserDoc.exists) {
            userDoc.createdAt = admin.firestore.FieldValue.serverTimestamp();
        }

        await db.collection('users').doc(uid).set(userDoc, { merge: true });
        await db.collection('partners').doc(uid).set({
            ...userDoc,
            uid,
            createdAt: existingUserDoc.exists ? (existingUserDoc.data().createdAt || admin.firestore.FieldValue.serverTimestamp()) : admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        // Send onboarding email non-blocking
        const passwordNote = linkedExisting
            ? (password && password.length >= 6 ? password : 'Use your existing account password')
            : password;

        setImmediate(() => {
            emailService.sendEmail(
                normalizedEmail,
                `Welcome to Pharma AI Guru Partner Portal - ${organizationName.trim()}`,
                'partner_welcome',
                {
                    partnerName: fullName.trim(),
                    organizationName: organizationName.trim(),
                    email: normalizedEmail,
                    passwordNote,
                    loginUrl: 'https://pharmaaiguru.com/login'
                }
            ).catch(err => {
                console.error('[partnerController] Failed to send partner onboarding email:', err.message);
            });
        });

        return res.status(linkedExisting ? 200 : 201).json({
            linkedExisting,
            message: linkedExisting
                ? `Existing account linked as partner (${normalizedEmail}) and onboarding email sent`
                : `Partner account created for ${fullName.trim()} and onboarding email sent`,
            partner: {
                id: uid,
                fullName: userDoc.fullName,
                email: userDoc.email,
                phone: userDoc.phone,
                organizationName: userDoc.organizationName,
                status: userDoc.status
            }
        });
    } catch (error) {
        console.error('Error creating partner account:', error);
        return res.status(500).json({ error: error.message || 'Failed to create partner account' });
    }
};

// Get all partnership applications (admin only)
const getAllApplications = async (req, res) => {
    try {
        const applicationsRef = db.collection('partner_applications');
        const snapshot = await applicationsRef.orderBy('createdAt', 'desc').get();
        
        const applications = [];
        snapshot.forEach(doc => {
            applications.push({
                id: doc.id,
                ...doc.data()
            });
        });

        res.status(200).json(applications);
    } catch (error) {
        console.error('Error fetching applications:', error);
        res.status(500).json({ error: 'Failed to fetch applications' });
    }
};

// Get single application by ID (admin only)
const getApplicationById = async (req, res) => {
    try {
        const { id } = req.params;
        const docRef = db.collection('partner_applications').doc(id);
        const doc = await docRef.get();

        if (!doc.exists) {
            return res.status(404).json({ error: 'Application not found' });
        }

        res.status(200).json({
            id: doc.id,
            ...doc.data()
        });
    } catch (error) {
        console.error('Error fetching application:', error);
        res.status(500).json({ error: 'Failed to fetch application' });
    }
};

// Create new partnership application (public)
const createApplication = async (req, res) => {
    try {
        const {
            companyName,
            contactPerson,
            email,
            phone,
            partnershipType,
            country,
            website,
            message
        } = req.body;

        // Validation
        if (!companyName || !contactPerson || !email || !phone || !partnershipType) {
            return res.status(400).json({ 
                error: 'Missing required fields: companyName, contactPerson, email, phone, partnershipType' 
            });
        }

        // Email validation
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return res.status(400).json({ error: 'Invalid email format' });
        }

        const applicationData = {
            companyName,
            contactPerson,
            email,
            phone,
            partnershipType,
            country: country || '',
            website: website || '',
            message: message || '',
            status: 'pending',
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const docRef = await db.collection('partner_applications').add(applicationData);

        res.status(201).json({
            id: docRef.id,
            ...applicationData,
            message: 'Partnership application submitted successfully'
        });
    } catch (error) {
        console.error('Error creating application:', error);
        res.status(500).json({ error: 'Failed to submit application' });
    }
};

// Update application status (admin only)
const updateApplicationStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!status || !['pending', 'approved', 'rejected'].includes(status)) {
            return res.status(400).json({ 
                error: 'Invalid status. Must be: pending, approved, or rejected' 
            });
        }

        const docRef = db.collection('partner_applications').doc(id);
        const doc = await docRef.get();

        if (!doc.exists) {
            return res.status(404).json({ error: 'Application not found' });
        }

        await docRef.update({
            status,
            updatedAt: new Date()
        });

        res.status(200).json({
            id,
            status,
            message: 'Application status updated successfully'
        });
    } catch (error) {
        console.error('Error updating application:', error);
        res.status(500).json({ error: 'Failed to update application' });
    }
};

// Delete application (admin only)
const deleteApplication = async (req, res) => {
    try {
        const { id } = req.params;
        const docRef = db.collection('partner_applications').doc(id);
        const doc = await docRef.get();

        if (!doc.exists) {
            return res.status(404).json({ error: 'Application not found' });
        }

        await docRef.delete();

        res.status(200).json({ 
            message: 'Application deleted successfully' 
        });
    } catch (error) {
        console.error('Error deleting application:', error);
        res.status(500).json({ error: 'Failed to delete application' });
    }
};

// Get authenticated partner's full dashboard data (coupons, students, courses, transactions)
const getPartnerDashboardData = async (req, res) => {
    try {
        const uid = req.user.uid;
        const userSnap = await db.collection('users').doc(uid).get();
        if (!userSnap.exists) {
            return res.status(404).json({ error: 'User profile not found' });
        }

        const userData = userSnap.data();
        const role = (userData.role || '').trim().toLowerCase();
        if (role !== 'partner' && role !== 'admin') {
            return res.status(403).json({ error: 'Forbidden: Partner access required' });
        }

        const partnerSnap = await db.collection('partners').doc(uid).get();
        const partnerProfile = partnerSnap.exists
            ? { id: uid, ...userData, ...partnerSnap.data() }
            : { id: uid, ...userData };

        // 1. Fetch all coupons assigned to this partner
        const couponsSnap = await db.collection('coupons')
            .where('partnerId', '==', uid)
            .get();

        const coupons = couponsSnap.docs.map(d => ({
            id: d.id,
            ...d.data()
        }));

        const couponCodeMap = new Map();
        const couponCodes = [];
        coupons.forEach(c => {
            const code = (c.code || c.id || '').toUpperCase().trim();
            if (code) {
                couponCodes.push(code);
                couponCodeMap.set(code, c);
            }
        });

        // 2. Fetch all courses (to enrich transactions, allowedCourses, and partner catalog)
        const coursesSnap = await db.collection('courses').get();
        const courseMap = new Map();
        const allCourses = [];
        coursesSnap.docs.forEach(d => {
            const cData = d.data();
            const published = cData.publishedVersion || {};
            const courseObj = {
                id: d.id,
                title: published.title || cData.title || 'Untitled Course',
                category: published.category || cData.category || 'General',
                level: published.level || cData.level || 'All Levels',
                price: Number(published.price ?? cData.price ?? 0),
                isFree: published.isFree === true || cData.isFree === true,
                instructorName: published.instructorName || cData.instructorName || 'Instructor',
                thumbnailUrl: published.thumbnailUrl || cData.thumbnailUrl || '',
                status: cData.status || 'draft',
                enrolledCount: Number(cData.enrolledCount || cData.studentsCount || 0)
            };
            courseMap.set(d.id, courseObj);
            allCourses.push(courseObj);
        });

        // 3. Fetch transactions that used any of this partner's coupons
        let rawTransactions = [];
        if (couponCodes.length > 0) {
            const chunks = [];
            for (let i = 0; i < couponCodes.length; i += 30) {
                chunks.push(couponCodes.slice(i, i + 30));
            }
            for (const chunk of chunks) {
                const txSnap = await db.collection('transactions')
                    .where('couponCode', 'in', chunk)
                    .get();
                txSnap.docs.forEach(d => {
                    rawTransactions.push({ id: d.id, ...d.data() });
                });
            }
        }

        // Sort transactions newest first
        rawTransactions.sort((a, b) => {
            const tA = a.createdAt?._seconds || (a.createdAt ? new Date(a.createdAt).getTime() / 1000 : 0);
            const tB = b.createdAt?._seconds || (b.createdAt ? new Date(b.createdAt).getTime() / 1000 : 0);
            return tB - tA;
        });

        // 4. Fetch unique students from transactions
        const uniqueUserIds = Array.from(new Set(rawTransactions.map(tx => tx.userId).filter(Boolean)));
        const userMap = new Map();
        if (uniqueUserIds.length > 0) {
            for (let i = 0; i < uniqueUserIds.length; i += 100) {
                const batchIds = uniqueUserIds.slice(i, i + 100);
                const refs = batchIds.map(id => db.collection('users').doc(id));
                const docs = await db.getAll(...refs);
                docs.forEach(d => {
                    if (d.exists) {
                        userMap.set(d.id, { id: d.id, ...d.data() });
                    }
                });
            }
        }

        // 5. Fetch enrollments for progress tracking
        const enrollmentMap = new Map();
        const enrollmentRefs = [];
        rawTransactions.forEach(tx => {
            if (tx.status === 'success' || tx.status === 'completed') {
                const cIds = String(tx.courseId || '').split(',').map(s => s.trim()).filter(Boolean);
                cIds.forEach(cId => {
                    if (tx.userId && cId) {
                        const docId = `${tx.userId}_${cId}`;
                        if (!enrollmentMap.has(docId)) {
                            enrollmentMap.set(docId, null);
                            enrollmentRefs.push(db.collection('enrollments').doc(docId));
                        }
                    }
                });
            }
        });

        if (enrollmentRefs.length > 0) {
            for (let i = 0; i < enrollmentRefs.length; i += 100) {
                const batchRefs = enrollmentRefs.slice(i, i + 100);
                const docs = await db.getAll(...batchRefs);
                docs.forEach(d => {
                    if (d.exists) {
                        enrollmentMap.set(d.id, d.data());
                    }
                });
            }
        }

        // 6. Build enriched transactions, students, per-coupon stats, and per-course stats
        const couponStats = new Map(); // code -> { revenue, successCount, studentIds: Set }
        const courseStats = new Map(); // courseId -> { enrollments, revenue, coupons: Set }
        const studentRecordsMap = new Map(); // userId -> student summary

        let totalRevenue = 0;
        const enrichedTransactions = rawTransactions.map(tx => {
            const student = userMap.get(tx.userId) || {};
            const cIds = String(tx.courseId || '').split(',').map(s => s.trim()).filter(Boolean);
            const courseTitles = cIds.map(id => courseMap.get(id)?.title || id);
            const isSuccess = tx.status === 'success' || tx.status === 'completed';
            const amount = Number(tx.amount || 0);
            const code = (tx.couponCode || '').toUpperCase().trim();

            if (isSuccess) {
                totalRevenue += amount;

                if (code) {
                    if (!couponStats.has(code)) {
                        couponStats.set(code, { revenue: 0, successCount: 0, studentIds: new Set() });
                    }
                    const cs = couponStats.get(code);
                    cs.revenue += amount;
                    cs.successCount += 1;
                    if (tx.userId) cs.studentIds.add(tx.userId);
                }

                cIds.forEach(cId => {
                    if (!courseStats.has(cId)) {
                        courseStats.set(cId, { enrollments: 0, revenue: 0, coupons: new Set() });
                    }
                    const cst = courseStats.get(cId);
                    cst.enrollments += 1;
                    cst.revenue += cIds.length > 1 ? amount / cIds.length : amount;
                    if (code) cst.coupons.add(code);
                });

                if (tx.userId) {
                    if (!studentRecordsMap.has(tx.userId)) {
                        studentRecordsMap.set(tx.userId, {
                            id: tx.userId,
                            fullName: student.fullName || tx.userName || 'Student',
                            email: student.email || tx.userEmail || '',
                            phone: student.phone || '',
                            collegeName: student.collegeName || '',
                            status: student.status || 'active',
                            totalSpent: 0,
                            couponsUsed: new Set(),
                            enrollments: []
                        });
                    }
                    const sRec = studentRecordsMap.get(tx.userId);
                    sRec.totalSpent += amount;
                    if (code) sRec.couponsUsed.add(code);

                    cIds.forEach(cId => {
                        const enrData = enrollmentMap.get(`${tx.userId}_${cId}`) || {};
                        sRec.enrollments.push({
                            courseId: cId,
                            courseTitle: courseMap.get(cId)?.title || cId,
                            couponCode: code,
                            amountPaid: cIds.length > 1 ? Math.round(amount / cIds.length) : amount,
                            progress: Number(enrData.progress || 0),
                            enrolledAt: tx.verifiedAt || tx.createdAt || enrData.enrolledAt || null,
                            transactionId: tx.paymentId || tx.orderId || tx.id
                        });
                    });
                }
            }

            return {
                id: tx.id,
                orderId: tx.orderId || tx.id,
                paymentId: tx.paymentId || null,
                userId: tx.userId,
                studentName: student.fullName || tx.userName || 'Student',
                studentEmail: student.email || tx.userEmail || '',
                studentPhone: student.phone || '',
                collegeName: student.collegeName || '',
                courseIds: cIds,
                courseTitle: courseTitles.join(', ') || 'Course',
                couponCode: code,
                amount,
                status: tx.status || 'pending',
                createdAt: tx.createdAt || null
            };
        });

        const enrichedCoupons = coupons.map(c => {
            const code = (c.code || c.id || '').toUpperCase().trim();
            const st = couponStats.get(code) || { revenue: 0, successCount: 0, studentIds: new Set() };
            const allowedCourseTitles = Array.isArray(c.allowedCourses)
                ? c.allowedCourses.map(id => courseMap.get(id)?.title || id)
                : [];
            return {
                ...c,
                code,
                revenueGenerated: st.revenue,
                successfulRedemptions: st.successCount,
                uniqueStudentsCount: st.studentIds.size,
                allowedCourseTitles
            };
        });

        const students = Array.from(studentRecordsMap.values()).map(s => ({
            ...s,
            couponsUsed: Array.from(s.couponsUsed)
        }));

        const courses = allCourses
            .filter(c => c.status === 'published' || courseStats.has(c.id))
            .map(c => {
                const cst = courseStats.get(c.id) || { enrollments: 0, revenue: 0, coupons: new Set() };
                return {
                    ...c,
                    partnerEnrollments: cst.enrollments,
                    partnerRevenue: Math.round(cst.revenue),
                    partnerCoupons: Array.from(cst.coupons)
                };
            });

        const totalCouponUses = enrichedCoupons.reduce((acc, c) => acc + Number(c.usedCount || c.successfulRedemptions || 0), 0);

        return res.status(200).json({
            partner: partnerProfile,
            coupons: enrichedCoupons,
            students,
            courses,
            transactions: enrichedTransactions,
            stats: {
                totalCoupons: enrichedCoupons.length,
                activeCoupons: enrichedCoupons.filter(c => c.isActive).length,
                totalUses: totalCouponUses,
                totalStudents: students.length,
                totalRevenue: Math.round(totalRevenue),
                totalCourses: courses.length
            }
        });
    } catch (error) {
        console.error('Error fetching partner dashboard data:', error);
        return res.status(500).json({ error: 'Failed to load partner dashboard data' });
    }
};

module.exports = {
    createPartnerAccount,
    getAllApplications,
    getApplicationById,
    createApplication,
    updateApplicationStatus,
    deleteApplication,
    getPartnerDashboardData
};
