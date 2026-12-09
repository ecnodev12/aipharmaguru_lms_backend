const express = require('express');
const router = express.Router();
const partnerController = require('../controllers/partnerController');
const auth = require('../middleware/authMiddleware');

// Authenticated partner dashboard data
router.get('/my-dashboard', auth, partnerController.getPartnerDashboardData);

// Admin route - Create or link partner account + send onboarding email
router.post('/admin/create-account', auth, partnerController.createPartnerAccount);

// Public route - Submit partnership application
router.post('/', partnerController.createApplication);

// Admin routes - Manage applications
router.get('/admin', partnerController.getAllApplications);
router.get('/admin/:id', partnerController.getApplicationById);
router.put('/admin/:id', partnerController.updateApplicationStatus);
router.delete('/admin/:id', partnerController.deleteApplication);

module.exports = router;
