import express from 'express';
import Stripe from 'stripe';
import { protect } from '../middleware/authMiddleware.js';
import Order from '../models/Order.js';

const router = express.Router();

const MAX_CART_ITEMS = 50;
const MAX_LINE_ITEM_LENGTH = 500;

let stripeClient = null;

// Lazy client so a missing STRIPE_SECRET_KEY never crashes the server boot
const getStripe = () => {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!stripeClient) stripeClient = new Stripe(key);
  return stripeClient;
};

const stripeUnavailable = (res) =>
  res.status(503).json({ success: false, message: 'Stripe Test Mode is not configured' });

const getClientUrl = () => process.env.CLIENT_URL || 'http://localhost:3000';

const toMinorUnits = (amount) => Math.max(1, Math.round(Number(amount) * 100));

// Stripe API errors carry their own HTTP status (400 for bad requests etc.)
const errorStatus = (error, fallback = 500) => {
  const status = Number(error?.statusCode || error?.status);
  return Number.isInteger(status) && status >= 400 && status < 600 ? status : fallback;
};

// Create the session in STRIPE_CURRENCY (default 'bdt'); if Stripe rejects the
// currency we retry once in 'usd' so test-mode checkout still works.
const createSessionWithCurrencyFallback = async (stripe, params) => {
  try {
    return await stripe.checkout.sessions.create(params);
  } catch (error) {
    const message = String(error?.message || '').toLowerCase();
    if (params.currency !== 'usd' && message.includes('currency')) {
      params.currency = 'usd';
      // Keep line items in the same currency as the session
      params.line_items = (params.line_items || []).map((item) => ({
        ...item,
        price_data: item.price_data ? { ...item.price_data, currency: 'usd' } : item,
      }));
      return stripe.checkout.sessions.create(params);
    }
    throw error;
  }
};

// Build validated line items either from an existing order or raw cart items
const buildLineItems = (source, currency) => {
  const items = source.map((item) => ({
    name: String(item.name || '').trim().slice(0, MAX_LINE_ITEM_LENGTH),
    price: Number(item.price),
    quantity: Number(item.quantity),
  }));

  for (const item of items) {
    if (!item.name || !Number.isFinite(item.price) || item.price <= 0) {
      return { error: 'Each item needs a name and a positive price' };
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      return { error: `Invalid quantity for "${item.name}"` };
    }
  }

  return {
    lineItems: items.map((item) => ({
      price_data: {
        currency,
        product_data: { name: item.name },
        unit_amount: toMinorUnits(item.price),
      },
      quantity: item.quantity,
    })),
  };
};

// POST /api/payments/create-checkout-session - Stripe Checkout (test mode)
router.post('/create-checkout-session', protect, async (req, res) => {
  try {
    const stripe = getStripe();
    if (!stripe) return stripeUnavailable(res);

    const { orderId } = req.body || {};
    let order = null;
    let sourceItems = null;
    let customerEmail = req.user.email || '';

    if (orderId) {
      if (!String(orderId).match(/^[0-9a-fA-F]{24}$/)) {
        return res.status(400).json({ success: false, message: 'Invalid orderId' });
      }

      order = await Order.findById(orderId);
      if (!order) {
        return res.status(404).json({ success: false, message: 'Order not found' });
      }

      const isOwner = String(order.customerId) === String(req.user._id);
      if (!isOwner && req.user.role !== 'admin') {
        return res.status(403).json({ success: false, message: 'Not your order' });
      }

      if (order.paymentStatus === 'paid') {
        return res.status(400).json({ success: false, message: 'Order is already paid' });
      }

      sourceItems = order.items;
      customerEmail = order.customerEmail || customerEmail;
    } else if (Array.isArray(req.body?.items) && req.body.items.length > 0) {
      if (req.body.items.length > MAX_CART_ITEMS) {
        return res
          .status(400)
          .json({ success: false, message: `Too many items (max ${MAX_CART_ITEMS})` });
      }
      sourceItems = req.body.items;
    } else {
      return res.status(400).json({
        success: false,
        message: 'Provide an orderId or a non-empty items array',
      });
    }

    const { lineItems, error } = buildLineItems(
      sourceItems,
      (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase()
    );
    if (error) {
      return res.status(400).json({ success: false, message: error });
    }

    const clientUrl = getClientUrl();
    const successUrl =
      `${clientUrl}/checkout?payment=success&session_id={CHECKOUT_SESSION_ID}` +
      (order ? `&orderId=${order._id}` : '');
    const cancelUrl = `${clientUrl}/checkout?payment=cancelled`;

    const session = await createSessionWithCurrencyFallback(stripe, {
      mode: 'payment',
      currency: (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase(),
      line_items: lineItems,
      success_url: successUrl,
      cancel_url: cancelUrl,
      customer_email: customerEmail || undefined,
      client_reference_id: order ? String(order._id) : undefined,
      metadata: order ? { orderId: String(order._id) } : {},
    });

    if (order) {
      // Lets verify-session / the webhook find this order again
      order.stripeSessionId = session.id;
      await order.save();
    }

    return res.json({
      success: true,
      sessionId: session.id,
      url: session.url,
      currency: session.currency,
      success_url: session.success_url,
      cancel_url: session.cancel_url,
    });
  } catch (error) {
    return res.status(errorStatus(error)).json({
      success: false,
      message: 'Failed to create checkout session',
      error: error.message,
    });
  }
});

// POST /api/payments/verify-session - confirm payment, mark the order paid
router.post('/verify-session', protect, async (req, res) => {
  try {
    const stripe = getStripe();
    if (!stripe) return stripeUnavailable(res);

    const sessionId = req.body?.session_id || req.body?.sessionId;
    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({ success: false, message: 'session_id is required' });
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);

    if (session.payment_status !== 'paid') {
      return res.status(400).json({
        success: false,
        message: 'Payment has not completed for this checkout session',
      });
    }

    const orderId = req.body?.orderId || session.metadata?.orderId;
    let order = null;

    if (orderId && String(orderId).match(/^[0-9a-fA-F]{24}$/)) {
      order = await Order.findById(orderId);
    }
    if (!order) {
      order = await Order.findOne({ stripeSessionId: session.id });
    }
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'No matching order found for this checkout session',
      });
    }

    const isOwner = String(order.customerId) === String(req.user._id);
    if (!isOwner && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not your order' });
    }

    // Idempotent: an already-paid order is returned as-is
    if (order.paymentStatus !== 'paid' || order.status !== 'confirmed') {
      order.paymentStatus = 'paid';
      order.status = 'confirmed';
      order.stripeSessionId = session.id;
      await order.save();
    }

    return res.json({ success: true, order });
  } catch (error) {
    return res.status(errorStatus(error)).json({
      success: false,
      message: 'Failed to verify checkout session',
      error: error.message,
    });
  }
});

// POST /api/payments/webhook - Stripe events (signature-verified)
// Mount with express.raw() in index.js when STRIPE_WEBHOOK_SECRET is set.
router.post('/webhook', async (req, res) => {
  try {
    const stripe = getStripe();
    if (!stripe) return stripeUnavailable(res);

    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      return res.status(503).json({
        success: false,
        message: 'Stripe webhook signing secret is not configured',
      });
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(
        req.body, // raw Buffer from express.raw()
        req.headers['stripe-signature'] || '',
        webhookSecret
      );
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: 'Webhook signature verification failed',
        error: err.message,
      });
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;

      if (session.payment_status === 'paid') {
        const orderId = session.metadata?.orderId || session.client_reference_id;
        let order = await Order.findOne({ stripeSessionId: session.id });

        if (!order && orderId && String(orderId).match(/^[0-9a-fA-F]{24}$/)) {
          order = await Order.findById(orderId);
        }

        if (order && order.paymentStatus !== 'paid') {
          order.paymentStatus = 'paid';
          order.status = 'confirmed';
          order.stripeSessionId = session.id;
          await order.save();
        }
      }
    }

    return res.json({ received: true });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Webhook processing failed',
      error: error.message,
    });
  }
});

export default router;
