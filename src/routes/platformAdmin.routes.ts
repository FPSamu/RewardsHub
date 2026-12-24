/**
 * Panel de la plataforma (solo el dueño de RewardsHub)
 *
 * Todas las rutas exigen requirePlatformAdmin y todo cambio queda en platformAuditLog.
 */
import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.middleware';
import { createPlatformAdminLimiter, requirePlatformAdmin } from '../middleware/platformAdmin.middleware';
import * as ctrl from '../controllers/platformAdmin.controller';

const router = Router();

router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
router.use(createPlatformAdminLimiter(), requirePlatformAdmin);

router.get('/session', ctrl.getSession);
router.get('/flags', asyncHandler(ctrl.listFlags));
router.post('/flags', asyncHandler(ctrl.createFlag));
router.patch('/flags/:key', asyncHandler(ctrl.updateFlag));

export default router;
