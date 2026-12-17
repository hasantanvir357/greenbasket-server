const express = routerequire('express');
const router = express.Router();
// const Order = require("../models/Order");
// const Product = require("../models/Product");
// const { protect, authorize } = require("../middleware/auth");

// Customer places order (attaches managerId / storeName from ordered items)
router.post('/', protect, async (req, res) => {
  try {
    const uid = req.user._id || req.user.id;
    const rawItems = req.body.items || [];
    const enrichedItems = await Promise.all(
      rawItems.map(async (i) => {
        const prod = i.product ? await Product.findById(i.product).lean() : null;
        return {
          product: i.product,
          name: i.name || prod?.name || 'Grocery Item',
          price: Number(i.price || prod?.price || 0),
          quantity: Number(i.quantity || 1),
          managerId: prod?.managerId || i.managerId,
          storeName: prod?.storeName || i.storeName,
        };
      })
    );

    const order = await Order.create({
      customerId: uid,
      items: enrichedItems,
      totalAmount: Number(req.body.totalAmount || 0),
      deliveryAddress: req.body.deliveryAddress,
      status: 'pending',
    });

    res.status(201).json({ success: true, order });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Customer order history
router.get('/my-orders', protect, async (req, res) => {
  try {
    const uid = req.user._id || req.user.id;
    const orders = await Order.find({ customerId: uid }).sort({ createdAt: -1 });
    res.json({ success: true, orders });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Manager sees only orders containing their items/store; Admin sees all
router.get('/manager', protect, authorize('store_manager', 'admin'), async (req, res) => {
  try {
    if (req.user.role === 'admin') {
      const orders = await Order.find().sort({ createdAt: -1 });
      return res.json({ success: true, orders });
    }
    const uid = String(req.user._id || req.user.id);
    const query = req.user.assignedStore
      ? { $or: [{ 'items.managerId': uid }, { 'items.storeName': req.user.assignedStore }] }
      : { 'items.managerId': uid };

    const orders = await Order.find(query).sort({ createdAt: -1 });
    res.json({ success: true, orders });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Update order condition: pending -> prepared -> delivered
router.patch('/:id/status', protect, authorize('store_manager', 'admin'), async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'prepared', 'delivered', 'cancelled'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid order status' });
    }
    const order = await Order.findByIdAndUpdate(req.params.id, { status }, { new: true });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    res.json({ success: true, order });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
