/**
 * Tarjeta del inicio de la app de clientes
 *
 * GET /home-card — la tarjeta vigente para esa plataforma (público)
 */
import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.middleware';
import { getHomeCard } from '../controllers/homeCard.controller';

const router = Router();

router.get('/', asyncHandler(getHomeCard));

export default router;
