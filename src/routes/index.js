import { Router } from 'express';
import productsRouter from './products.js';
import ordersRouter from './orders.js';
import analyticsRouter from './analytics.js';
import settingsRouter from './settings.js';

const router = Router();

router.use('/products', productsRouter);
router.use('/orders', ordersRouter);
router.use('/analytics', analyticsRouter);
router.use('/settings', settingsRouter);

export default router;