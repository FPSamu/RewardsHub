/**
 * Panel de la plataforma (solo el dueño de RewardsHub)
 *
 * Todas las rutas exigen requirePlatformAdmin. Todo cambio, y cada consulta
 * del detalle de un cliente, queda en platformAuditLog.
 */
import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.middleware';
import { createPlatformAdminLimiter, requirePlatformAdmin } from '../middleware/platformAdmin.middleware';
import * as cards from '../controllers/homeCard.controller';
import * as ctrl from '../controllers/platformAdmin.controller';
import * as blocks from '../controllers/platformBlock.controller';
import * as metrics from '../controllers/platformMetrics.controller';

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

router.get('/summary', asyncHandler(metrics.summary));
router.get('/timeseries', asyncHandler(metrics.timeseries));
router.get('/attention', asyncHandler(metrics.attention));
router.get('/businesses', asyncHandler(metrics.listBusinesses));
router.get('/businesses/:id', asyncHandler(metrics.getBusiness));
router.get('/customers', asyncHandler(metrics.listCustomers));
router.get('/customers/:id', asyncHandler(metrics.getCustomer));
router.patch('/accounts/:type/:id/internal', asyncHandler(metrics.setInternal));
router.post('/accounts/:type/:id/block', asyncHandler(blocks.block));
router.post('/accounts/:type/:id/unblock', asyncHandler(blocks.unblock));
router.get('/businesses/:id/open-invoices', asyncHandler(blocks.openInvoices));
router.post('/businesses/:id/temporary-pin', asyncHandler(blocks.temporaryPin));
router.get('/audit', asyncHandler(metrics.listAudit));

router.get('/emails', asyncHandler(metrics.listEmails));
router.get('/pushes', asyncHandler(metrics.listPushes));
router.get('/cards', asyncHandler(cards.listCards));
router.post('/cards', asyncHandler(cards.createCard));
router.patch('/cards/:id', asyncHandler(cards.updateCard));
router.post('/cards/image', asyncHandler(cards.uploadImage));

export default router;
