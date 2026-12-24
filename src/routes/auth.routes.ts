/**
 * Authentication routes
 *
 * Exposes three routes used by the frontend or API clients:
 * - POST /auth/register -> register a new user
 * - POST /auth/login    -> obtain JWT token
 * - GET  /auth/me       -> get current user (requires Bearer token)
 */
import { Router } from 'express';
import multer from 'multer';
import * as authCtrl from '../controllers/auth.controller';
import { authenticate } from '../middleware/auth.middleware';
import { authenticateBusiness } from '../middleware/business.middleware';
import { asyncHandler } from '../middleware/asyncHandler.middleware';

const router = Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB limit
    },
});

router.post('/check-email', authCtrl.checkEmail);
router.post('/register', authCtrl.register);
router.post('/login', authCtrl.login);
router.get('/me', authenticate, authCtrl.me);
router.put('/me', authenticate, authCtrl.updateMe);
router.post('/profile-picture', authenticate, upload.single('profilePicture'), authCtrl.uploadProfilePicture);

// Email verification and password reset
router.get('/verify-email', asyncHandler(authCtrl.verifyEmail));
router.post('/resend-verification', authenticate, authCtrl.resendVerification);
router.post('/forgot-password', asyncHandler(authCtrl.forgotPassword));
router.post('/reset-password', asyncHandler(authCtrl.resetPassword));

// Cashier login (email + contraseña de sucursal, sin Firebase)
router.post('/cashier-login', asyncHandler(authCtrl.cashierLogin));

// FCM token
router.put('/fcm-token', authenticate, authCtrl.updateFcmToken);

// Refresh and logout endpoints
router.post('/refresh', authCtrl.refresh);
router.post('/logout', authCtrl.logout);

// Datos de un cliente: solo para un negocio del que es cliente
router.get('/:id', authenticateBusiness, authCtrl.getUserById);

export default router;
