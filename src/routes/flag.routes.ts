/**
 * Feature flags
 *
 * GET /flags — qué funciones están encendidas para esta app y esta cuenta (público, sesión opcional)
 */
import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.middleware';
import { getFlags } from '../controllers/flag.controller';

const router = Router();

router.get('/', asyncHandler(getFlags));

export default router;
