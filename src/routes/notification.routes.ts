/**
 * Notification routes
 *
 * POST /notifications/trigger   — business triggers notifications for their customers
 * POST /notifications/run-batch, /run-engagement — envíos a todos los clientes (requieren ADMIN_SECRET)
 */
import { Router } from 'express';
import { authenticateBusiness } from '../middleware/business.middleware';
import { requireAdminSecret } from '../middleware/adminSecret.middleware';
import { triggerBusinessNotifications, runBatch, runEngagement } from '../controllers/notification.controller';

const router = Router();

router.post('/trigger', authenticateBusiness, triggerBusinessNotifications);
router.post('/run-batch', requireAdminSecret, runBatch);
router.post('/run-engagement', requireAdminSecret, runEngagement);

export default router;
