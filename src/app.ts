import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import authRoutes from './routes/auth.routes';
import businessRoutes from './routes/business.routes';
import systemRoutes from './routes/system.routes';
import rewardRoutes from './routes/reward.routes';
import userPointsRoutes from './routes/userPoints.routes';
import transactionRoutes from './routes/transaction.routes';
import subscriptionRoutes from './routes/subscription.routes';
import webhookRoutes from './routes/webhook.routes';
import deliveryRoutes from './routes/delivery.routes';
import workShiftRoutes from './routes/workShift.routes';
import reportRoutes from './routes/report.routes';
import notificationRoutes from './routes/notification.routes';
import passRoutes from './routes/pass.routes';
import membershipRoutes from './routes/membership.routes';
import appVersionRoutes from './routes/appVersion.routes';
import flagRoutes from './routes/flag.routes';
import homeCardRoutes from './routes/homeCard.routes';
import platformAdminRoutes from './routes/platformAdmin.routes';

const app = express();

// Cuántos proxies hay delante (en Render, los que muestre /platform-admin/session).
// Sin la variable, req.ip es la del último proxy: nadie puede falsificarla, pero
// todas las visitas comparten el límite de solicitudes del panel.
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS);
if (Number.isInteger(trustProxyHops) && trustProxyHops > 0) app.set('trust proxy', trustProxyHops);

// Webhook routes MUST come before express.json() for raw body parsing
app.use('/webhooks', webhookRoutes);

app.use(helmet());

// CORS configuration
const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(',').map(origin => origin.trim()) || [];

const corsOptions = {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
        // Allow requests with no origin (like mobile apps, Postman, or curl)
        if (!origin) {
            return callback(null, true);
        }

        // In development, allow all origins
        if (process.env.NODE_ENV !== 'production') {
            console.log(`[CORS] Allowing origin in development: ${origin}`);
            return callback(null, true);
        }

        // In production, check against allowed origins
        if (allowedOrigins.length === 0) {
            console.warn('[CORS] WARNING: No ALLOWED_ORIGINS configured in production!');
            return callback(new Error('CORS not configured'), false);
        }

        if (allowedOrigins.includes(origin)) {
            console.log(`[CORS] Allowing origin: ${origin}`);
            return callback(null, true);
        } else {
            console.warn(`[CORS] Blocking origin: ${origin}`);
            return callback(new Error('Not allowed by CORS'), false);
        }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-token'],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
    maxAge: 600, // Cache preflight requests for 10 minutes
};

app.use(cors(corsOptions));

// Las búsquedas del panel llevan nombres y correos: no van al log
morgan.token('url', (req: express.Request) => (req.originalUrl || req.url).replace(/([?&]q=)[^&]*/g, '$1…'));
app.use(morgan('dev'));
app.use(express.json());

/**
 * Health endpoint useful for readiness/liveness checks.
 */
app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
});

app.get('/', (req, res) => {
    res.send('Server Working!');
})

/**
 * Mount authentication routes under /auth
 * - POST /auth/register
 * - POST /auth/login
 * - GET  /auth/me (protected)
 */
app.use('/auth', authRoutes);
app.use('/business', businessRoutes);
app.use('/systems', systemRoutes);
app.use('/rewards', rewardRoutes);
app.use('/user-points', userPointsRoutes);
app.use('/transactions', transactionRoutes);
app.use('/subscription', subscriptionRoutes);
app.use('/delivery', deliveryRoutes);
app.use('/work-shifts', workShiftRoutes);
app.use('/report', reportRoutes);
app.use('/notifications', notificationRoutes);
app.use('/passes', passRoutes);
app.use('/memberships', membershipRoutes);
app.use('/app-version', appVersionRoutes);
app.use('/flags', flagRoutes);
app.use('/home-card', homeCardRoutes);
app.use('/platform-admin', platformAdminRoutes);

export default app;
