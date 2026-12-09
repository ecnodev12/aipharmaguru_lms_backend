const emailService = require('./emailService');
const admin = require('../config/firebase');

/**
 * Delay helper for rate-limiting email dispatches (e.g. 750ms between sends)
 */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Asynchronously processes a list of enrolled students one by one in the background.
 * Guarantees zero blocking of the calling HTTP request or database transactions.
 *
 * @param {object} params
 * @param {string} params.courseId - Target course ID
 * @param {string} params.courseTitle - Course Title
 * @param {string} [params.instructorName] - Course Instructor Name
 * @param {string} [params.collegeName] - Institution or College Name
 * @param {string} [params.enrolledBy] - Admin/Trainer Email who triggered the enrollment
 * @param {Array<{name?: string, email: string, collegeName?: string}>} params.students - Array of students
 * @param {string} [params.jobId] - Unique Job ID for audit logs
 */
const processBulkEmailsInBackground = async ({
    courseId,
    courseTitle,
    instructorName,
    collegeName,
    enrolledBy,
    students,
    jobId
}) => {
    console.log(`[bulkEnrollmentService] Starting background email dispatch for Job ${jobId}: ${students.length} recipient(s) for course "${courseTitle}".`);

    const db = admin.firestore ? admin.firestore() : null;
    let successfulCount = 0;
    let failedCount = 0;
    const errors = [];

    const effectiveInstructor = instructorName || 'Course Instructor';
    const effectiveCourseTitle = courseTitle || 'Enrolled Course';
    const effectiveCourseUrl = `https://pharmaaiguru.com/dashboard`;
    const formattedDate = new Date().toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });

    for (let i = 0; i < students.length; i++) {
        const student = students[i];
        const rawEmail = student.email || '';
        const targetEmail = rawEmail.trim().toLowerCase();
        const studentName = (student.name && student.name.trim()) || 'Student';
        const studentCollege = student.collegeName || collegeName || 'N/A';

        if (!targetEmail || !targetEmail.includes('@')) {
            console.warn(`[bulkEnrollmentService] Skipping invalid email at index ${i}: "${rawEmail}"`);
            failedCount++;
            continue;
        }

        try {
            console.log(`[bulkEnrollmentService] (${i + 1}/${students.length}) Sending enrollment email to: ${targetEmail}`);

            const templateData = {
                studentName,
                studentEmail: targetEmail,
                courseTitle: effectiveCourseTitle,
                instructorName: effectiveInstructor,
                collegeName: studentCollege,
                enrollmentDate: formattedDate,
                courseUrl: effectiveCourseUrl,
                loginUrl: 'https://pharmaaiguru.com/dashboard'
            };

            await emailService.sendEmail(
                targetEmail,
                `Complimentary Course Enrollment: ${effectiveCourseTitle}`,
                'free_course_enrollment',
                templateData
            );

            successfulCount++;

            // Update matching bulk_enrollments document in Firestore if db is active
            if (db && courseId) {
                try {
                    const snap = await db.collection('bulk_enrollments')
                        .where('courseId', '==', courseId)
                        .where('studentEmail', '==', targetEmail)
                        .limit(5)
                        .get();

                    if (!snap.empty) {
                        const batch = db.batch();
                        snap.docs.forEach((d) => {
                            batch.update(d.ref, {
                                emailSent: true,
                                emailSentAt: admin.firestore.FieldValue ? admin.firestore.FieldValue.serverTimestamp() : new Date(),
                                emailJobId: jobId
                            });
                        });
                        await batch.commit();
                    }
                } catch (dbErr) {
                    console.warn(`[bulkEnrollmentService] Could not update Firestore status for ${targetEmail}:`, dbErr.message);
                }
            }
        } catch (emailErr) {
            console.error(`[bulkEnrollmentService] Failed to send email to ${targetEmail}:`, emailErr.message);
            failedCount++;
            errors.push({ email: targetEmail, error: emailErr.message });
        }

        // Throttle to respect SMTP rate limits (750ms interval between sends)
        if (i < students.length - 1) {
            await delay(750);
        }
    }

    console.log(`[bulkEnrollmentService] Completed Job ${jobId}: ${successfulCount} sent successfully, ${failedCount} failed.`);

    // Persist job summary record in email_jobs collection for audit log
    if (db) {
        try {
            await db.collection('email_jobs').doc(jobId).set({
                jobId,
                type: 'bulk_free_enrollment',
                courseId: courseId || null,
                courseTitle: effectiveCourseTitle,
                instructorName: effectiveInstructor,
                enrolledBy: enrolledBy || 'system',
                totalRecipients: students.length,
                successfulCount,
                failedCount,
                errors: errors.slice(0, 50),
                status: 'completed',
                completedAt: admin.firestore.FieldValue ? admin.firestore.FieldValue.serverTimestamp() : new Date()
            }, { merge: true });
        } catch (jobErr) {
            console.warn('[bulkEnrollmentService] Error saving job summary:', jobErr.message);
        }
    }
};

/**
 * Enqueue bulk enrollment notifications.
 * Returns immediately while scheduling the background worker.
 *
 * @param {object} payload
 * @returns {object} status payload with jobId
 */
const queueBulkEnrollmentEmails = (payload) => {
    const { courseId, courseTitle, instructorName, collegeName, enrolledBy, students } = payload;

    if (!Array.isArray(students) || students.length === 0) {
        return {
            success: false,
            message: 'No students provided for bulk email dispatch',
            queuedCount: 0
        };
    }

    const jobId = `bulk_mail_${courseId || 'course'}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // Fire-and-forget in Node.js event loop
    setImmediate(() => {
        processBulkEmailsInBackground({
            courseId,
            courseTitle,
            instructorName,
            collegeName,
            enrolledBy,
            students,
            jobId
        }).catch((err) => {
            console.error(`[bulkEnrollmentService] Uncaught error in background job ${jobId}:`, err);
        });
    });

    return {
        success: true,
        jobId,
        message: `Background email job queued for ${students.length} recipient(s)`,
        queuedCount: students.length
    };
};

module.exports = {
    queueBulkEnrollmentEmails,
    processBulkEmailsInBackground
};
