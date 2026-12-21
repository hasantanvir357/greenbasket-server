import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import authRoutes from './routes/authRoutes.js';
import productRoutes from './routes/productRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import userRoutes from './routes/userRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import assistantRoutes from './routes/assistantRoutes.js';

const app = express();
const PORT = process.env.PORT || 5000;
const DB_NAME = process.env.DB_NAME || 'GreenBasket';

const normalizeOrigin = (value) => (typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '');

const allowedOrigins = [
  'http://localhost:3000',
  normalizeOrigin(process.env.CLIENT_URL),
  'https://greenbasket-client-three.vercel.app',
].filter(Boolean);

const localOriginPattern = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const vercelPreviewPattern = /^https:\/\/(?:[a-z0-9-]+\.)*vercel\.app$/i;

const isAllowedOrigin = (origin) => {
  const normalized = normalizeOrigin(origin);
  return (
    allowedOrigins.includes(normalized) ||
    localOriginPattern.test(normalized) ||
    vercelPreviewPattern.test(normalized)
  );
};

const corsOptions = {
  origin: (origin, cb) => {
    if (!origin || isAllowedOrigin(origin)) return cb(null, true);
    return cb(Object.assign(new Error(`Origin not allowed by CORS: ${origin}`), { status: 403 }));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

// One CORS instance for the whole app (including preflight OPTIONS and Google auth).
app.use(cors(corsOptions));

// Cached MongoDB connection helper (safe for Vercel serverless cold starts)
let connectPromise = null;

async function connectDB() {
  if (mongoose.connection.readyState === 1) return mongoose.connection;

  const mongoUri = (process.env.MONGO_URI || process.env.MONGODB_URI || '').trim();
  if (!mongoUri) {
    throw Object.assign(new Error('Database is not configured (MONGO_URI missing).'), { status: 503 });
  }

  if (!connectPromise) {
    connectPromise = mongoose
      .connect(mongoUri, {
        dbName: DB_NAME,
        serverSelectionTimeoutMS: 10000,
      })
      .then((conn) => {
        console.log(`MongoDB connected successfully (db: ${DB_NAME})`);
        return conn;
      })
      .catch((error) => {
        connectPromise = null;
        throw error;
      });
  }

  return connectPromise;
}

// Stripe webhook needs the raw body for signature verification.
// Registered before express.json so the payload arrives as a Buffer.
if (process.env.STRIPE_WEBHOOK_SECRET) {
  app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));
}

app.use(express.json());

// Ensure MongoDB is connected before handling any /api/* route on serverless cold starts.
app.use('/api', async (req, res, next) => {
  if (req.method === 'OPTIONS' || req.path === '/auth/logout') return next();
  try {
    await connectDB();
    return next();
  } catch (error) {
    return next(
      Object.assign(new Error(error?.message || 'Database connection failed. Please try again.'), {
        status: error?.status || 503,
      })
    );
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/users', userRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/chat', assistantRoutes); // alias

app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Smart Grocery API is running',
  });
});

// Unknown routes -> JSON (never an HTML error page)
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Central error handler -> JSON (never an HTML error page)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal server error',
  });
});

// Local development server
if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
  connectDB().catch((error) => {
    console.error('MongoDB connection error:', error.message);
  });
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

export default app;
