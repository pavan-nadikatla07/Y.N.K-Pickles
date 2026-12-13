import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import path from 'path';
import mongoose from 'mongoose';

import authRoutes from './routes/authRoutes.js';
import productRoutes from './routes/productRoutes.js';
import cartRoutes from './routes/cartRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import logisticsRoutes from './routes/logisticsRoutes.js';
import { errorHandler } from './middleware/errorHandler.js';

const app = express();

// Trust Vercel & Render reverse proxies for HTTPS detection & rate limiting
app.set('trust proxy', 1);

// Security HTTP headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }
  })
);

const normalizeOrigin = (val) =>
  typeof val === 'string' ? val.trim().replace(/\/+$/, '') : '';

// CORS configuration supporting credentials (cookies), Vercel proxy/direct origins, and localhost
const configuredOrigins = [process.env.CLIENT_URL, process.env.ALLOWED_ORIGINS]
  .filter(Boolean)
  .flatMap((v) => v.split(','))
  .map(normalizeOrigin)
  .filter(Boolean);

const allowedOrigins = new Set([
  'https://y-n-k-pickles.vercel.app',
  'https://y-n-k-pickles.onrender.com',
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
  ...configuredOrigins
]);

const isAllowedOrigin = (origin) => {
  const clean = normalizeOrigin(origin);
  if (allowedOrigins.has(clean)) return true;
  if (/^https:\/\/y-n-k-pickles(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(clean)) {
    return true;
  }
  return false;
};

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, curl, health checks, or same-origin)
      if (!origin || isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      const corsErr = new Error(`Origin ${origin} not allowed by CORS`);
      corsErr.statusCode = 403;
      return callback(corsErr);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
  })
);

// Body parsers & cookie parser
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Request logging (non-sensitive)
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Serve uploaded images statically
const uploadDir = path.resolve(process.cwd(), 'uploads');
app.use('/uploads', express.static(uploadDir));

// API health check (Monitors server and MongoDB readyState)
app.get('/api/v1/health', (req, res) => {
  const isDbReady = mongoose.connection.readyState === 1;
  const dbStatus =
    mongoose.connection.readyState === 1
      ? 'connected'
      : mongoose.connection.readyState === 2
      ? 'connecting'
      : 'disconnected';

  res.status(isDbReady ? 200 : 503).json({
    status: isDbReady ? 'healthy' : 'degraded',
    database: {
      status: dbStatus,
      readyState: mongoose.connection.readyState,
      name: mongoose.connection.name || 'ynk_pickles'
    },
    timestamp: new Date().toISOString(),
    service: 'YNK Pickles API',
    uptime: process.uptime()
  });
});

// Middleware: Guard database-dependent API endpoints against broken connections
const requireDbReady = (req, res, next) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: 'Database connection is temporarily unavailable. Please retry shortly.'
    });
  }
  next();
};

// Mount versioned API routes with database readiness check
app.use('/api/v1/auth', requireDbReady, authRoutes);
app.use('/api/v1/products', requireDbReady, productRoutes);
app.use('/api/v1/cart', requireDbReady, cartRoutes);
app.use('/api/v1/settings', requireDbReady, settingsRoutes);
app.use('/api/v1/admin', requireDbReady, adminRoutes);
app.use('/api/v1/logistics', logisticsRoutes);

// Catch 404 for unhandled API routes
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    message: `API endpoint '${req.originalUrl}' not found.`
  });
});

// Centralized error handling middleware
app.use(errorHandler);

export default app;
