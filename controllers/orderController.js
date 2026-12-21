import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Product from '../models/Product.js';

const ORDER_STATUSES = ['pending', 'confirmed', 'delivered', 'cancelled'];
const PAYMENT_METHODS = ['cod', 'virtual_card', 'stripe'];
const MAX_CANCEL_REASON = 500;

// Optional free-text reason for cancellation; invalid values are rejected by callers.
const parseCancelReason = (value) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > MAX_CANCEL_REASON) return null;
  const trimmed = value.trim();
  return trimmed || undefined;
};

// Atomic stock reservation: never deduct more than available, so stock stays >= 0.
const reserveStock = async (product, quantity) => {
  if (!product || !mongoose.isValidObjectId(product._id)) return true; // seed-only
  const result = await Product.updateOne(
    { _id: product._id, stock: { $gte: quantity } },
    { $inc: { stock: -quantity } }
  );
  return result.modifiedCount === 1;
};

// Resolve a product by ObjectId first, then by seedId (data/products.json items).
const findProduct = async (id) => {
  if (!id) return null;
  if (mongoose.isValidObjectId(id)) {
    const byId = await Product.findById(id);
    if (byId) return byId;
  }
  return Product.findOne({ seedId: String(id) });
};

// Give stock back for items of a non-dummy order (missing products are skipped).
const restoreStock = async (order) => {
  for (const item of order.items || []) {
    if (!mongoose.isValidObjectId(item.productId)) continue;
    await Product.updateOne(
      { _id: item.productId },
      { $inc: { stock: Number(item.quantity) || 0 } }
    );
  }
};

// POST /api/orders - place an order (validates stock, deducts it atomically)
export const createOrder = async (req, res) => {
  try {
    // Buyer orders are customer-only; managers/admins must not place them
    if (req.user.role !== 'customer') {
      return res.status(403).json({
        success: false,
        message: 'Only customers can place orders',
      });
    }

    const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Order must contain at least one item',
      });
    }

    const isDummy = req.body.isDummy === true || req.body.isDummy === 'true';
    const paymentMethod = PAYMENT_METHODS.includes(req.body.paymentMethod)
      ? req.body.paymentMethod
      : 'cod';
    // Real payments settle later (Stripe webhook); only the mock card is instant.
    const paymentStatus = paymentMethod === 'virtual_card' ? 'paid' : 'pending';

    const deliveryAddress =
      typeof req.body.deliveryAddress === 'string'
        ? req.body.deliveryAddress.trim()
        : req.body.deliveryAddress
          ? JSON.stringify(req.body.deliveryAddress)
          : '';
    if (!deliveryAddress) {
      return res.status(400).json({
        success: false,
        message: 'Delivery address is required',
      });
    }

    // 1) Resolve every item and validate quantities / stock before touching DB
    const resolved = [];
    for (const raw of rawItems) {
      const productId = raw.productId || raw.product || '';
      const quantity = Number(raw.quantity);

      if (!Number.isInteger(quantity) || quantity < 1) {
        return res.status(400).json({
          success: false,
          message: `Invalid quantity for "${raw.name || productId || 'item'}"`,
        });
      }

      const product = await findProduct(productId);
      if (!product && !raw.name) {
        return res.status(400).json({
          success: false,
          message: `Unknown product: ${productId || 'missing id'}`,
        });
      }

      // Server-authoritative price when the product exists
      const price = product ? (product.discountPrice ?? product.price) : Number(raw.price);
      if (!Number.isFinite(price) || price < 0) {
        return res.status(400).json({
          success: false,
          message: `Invalid price for "${product?.name || raw.name}"`,
        });
      }

      if (!isDummy && product && (product.stock ?? 0) < quantity) {
        return res.status(400).json({
          success: false,
          message: `Insufficient stock for "${product.name}" (available: ${product.stock ?? 0})`,
        });
      }

      resolved.push({ product, quantity });
    }

    // 2) Reserve stock atomically ($gte guard keeps stock >= 0); roll back on failure
    if (!isDummy) {
      const deducted = [];
      for (const { product, quantity } of resolved) {
        if (!(await reserveStock(product, quantity))) {
          for (const done of deducted) {
            await Product.updateOne({ _id: done.product._id }, { $inc: { stock: done.quantity } });
          }
          return res.status(400).json({
            success: false,
            message: `Insufficient stock for "${product.name}"`,
          });
        }
        if (product && mongoose.isValidObjectId(product._id)) deducted.push({ product, quantity });
      }
    }

    const items = resolved.map(({ product, quantity }, index) => {
      const raw = rawItems[index];
      return {
        productId: String(product?._id || raw.productId || raw.product),
        name: product?.name || raw.name,
        price: product ? (product.discountPrice ?? product.price) : Number(raw.price),
        quantity,
        category: product?.category || raw.category || '',
        storeName: product?.storeName || raw.storeName || '',
        managerId: product?.managerId ? String(product.managerId) : raw.managerId ? String(raw.managerId) : '',
        branch: product?.branch || raw.branch || '',
        image: product?.image || raw.image || '',
      };
    });

    const totalAmount = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const orderBranch = items.find((i) => i.branch)?.branch || '';

    const order = await Order.create({
      customerId: req.user._id,
      customerEmail: req.user.email || '',
      customerName: req.user.name || '',
      items,
      totalAmount,
      deliveryAddress,
      branch: orderBranch,
      paymentMethod,
      paymentStatus,
      status: 'pending',
      isDummy,
    });

    return res.status(201).json({ success: true, order });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to place order',
      error: error.message,
    });
  }
};

// GET /api/orders/my - logged-in customer's order history
export const getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find({ customerId: req.user._id }).sort({ createdAt: -1 });
    return res.json({ success: true, orders });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch your orders',
      error: error.message,
    });
  }
};

// GET /api/orders/manager - orders for this manager's branch only
export const getManagerOrders = async (req, res) => {
  try {
    if (req.user.role === 'admin') {
      const all = await Order.find().sort({ createdAt: -1 });
      return res.json({ success: true, orders: all });
    }

    const branch = req.user.branch || 'Lalbagh';
    const orders = await Order.find({ branch }).sort({ createdAt: -1 });
    return res.json({ success: true, orders });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch orders',
      error: error.message,
    });
  }
};

// GET /api/orders - admin all branches, managers only their branch
export const getAllOrders = async (req, res) => {
  try {
    const branchFilter =
      req.user.role === 'admin' ? {} : { branch: req.user.branch || 'Lalbagh' };
    const statusFilter = req.query.scope === 'all' ? {} : { status: { $ne: 'delivered' } };
    const orders = await Order.find({ ...branchFilter, ...statusFilter }).sort({
      createdAt: -1,
    });
    return res.json({ success: true, orders });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch orders',
      error: error.message,
    });
  }
};

// PATCH /api/orders/:id/cancel - owner cancels and gets stock back
export const cancelOrder = async (req, res) => {
  try {
    const cancelReason = parseCancelReason(req.body?.cancelReason);
    if (cancelReason === null) {
      return res.status(400).json({
        success: false,
        message: `cancelReason must be a string up to ${MAX_CANCEL_REASON} characters`,
      });
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const isOwner = String(order.customerId) === String(req.user._id);
    if (!isOwner && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not allowed to cancel this order' });
    }

    if (!['pending', 'confirmed'].includes(order.status)) {
      return res.status(400).json({
        success: false,
        message: `A ${order.status} order can no longer be cancelled`,
      });
    }

    order.status = 'cancelled';
    if (cancelReason !== undefined) order.set('cancelReason', cancelReason, { strict: false });
    await order.save();

    if (!order.isDummy) {
      await restoreStock(order);
    }

    return res.json({ success: true, order });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to cancel order',
      error: error.message,
    });
  }
};

// PATCH /api/orders/:id/status - admin updates fulfilment status
export const updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid order status' });
    }

    const cancelReason = status === 'cancelled' ? parseCancelReason(req.body?.cancelReason) : undefined;
    if (cancelReason === null) {
      return res.status(400).json({
        success: false,
        message: `cancelReason must be a string up to ${MAX_CANCEL_REASON} characters`,
      });
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (req.user.role !== 'admin' && order.branch !== (req.user.branch || 'Lalbagh')) {
      return res.status(403).json({ success: false, message: 'Not allowed for this branch' });
    }

    const previousStatus = order.status;
    order.status = status;
    if (cancelReason !== undefined) order.set('cancelReason', cancelReason, { strict: false });
    await order.save();

    // Cancelling through this route must also give the stock back
    if (status === 'cancelled' && previousStatus !== 'cancelled' && !order.isDummy) {
      await restoreStock(order);
    }

    return res.json({ success: true, order });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to update order status',
      error: error.message,
    });
  }
};

// GET /api/orders/stats - lightweight dashboard counts
export const getOrderStats = async (req, res) => {
  try {
    const filter = req.user.role === 'admin' ? {} : { branch: req.user.branch || 'Lalbagh' };

    const [totalOrders, deliveredOrders, pendingOrders, confirmedOrders] = await Promise.all([
      Order.countDocuments(filter),
      Order.countDocuments({ ...filter, status: 'delivered' }),
      Order.countDocuments({ ...filter, status: 'pending' }),
      Order.countDocuments({ ...filter, status: 'confirmed' }),
    ]);

    const activeOrders = pendingOrders + confirmedOrders;
    return res.json({
      success: true,
      stats: {
        totalOrders,
        activeOrders,
        pendingOrders,
        deliveredOrders,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch order stats',
      error: error.message,
    });
  }
};

// DELETE /api/orders/:id - admin removes an order
export const deleteOrder = async (req, res) => {
  try {
    const order = await Order.findByIdAndDelete(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    return res.json({ success: true, message: 'Order deleted' });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to delete order',
      error: error.message,
    });
  }
};
