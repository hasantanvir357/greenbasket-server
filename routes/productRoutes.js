const express = require('express');
const router = express.Router();
// ধরো তোমার Product মডেল ও auth/role মিডলওয়্যার আছে:
// const Product = require("../models/Product");
// const { protect, authorize } = require("../middleware/auth");

// Public catalog: default approved items only
router.get('/', async (req, res) => {
  try {
    const filter = req.query.includeAll === 'true' ? {} : { approvalStatus: 'approved' };
    if (req.query.category && req.query.category !== 'All') {
      filter.category = req.query.category;
    }
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const products = await Product.find(filter).sort({ createdAt: -1 }).limit(limit);
    res.json({ success: true, products });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Manager creates product -> always starts as 'pending'
router.post('/', protect, authorize('store_manager', 'admin'), async (req, res) => {
  try {
    const product = await Product.create({
      ...req.body,
      managerId: req.user._id || req.user.id,
      storeName: req.body.storeName || req.user.assignedStore || 'GreenBasket Store',
      approvalStatus: req.user.role === 'admin' ? 'approved' : 'pending',
    });
    res.status(201).json({ success: true, product });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Manager edits/deletes ONLY their own product; Admin can edit/delete any
router.put('/:id', protect, authorize('store_manager', 'admin'), async (req, res) => {
  try {
    const item = await Product.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Not found' });

    const uid = String(req.user._id || req.user.id);
    if (req.user.role !== 'admin' && String(item.managerId) !== uid) {
      return res.status(403).json({ success: false, message: 'Not allowed' });
    }

    const updated = await Product.findByIdAndUpdate(
      req.params.id,
      {
        ...req.body,
        approvalStatus: req.user.role === 'admin' ? req.body.approvalStatus || item.approvalStatus : 'pending',
      },
      { new: true }
    );
    res.json({ success: true, product: updated });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/:id', protect, authorize('store_manager', 'admin'), async (req, res) => {
  try {
    const item = await Product.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Not found' });

    const uid = String(req.user._id || req.user.id);
    if (req.user.role !== 'admin' && String(item.managerId) !== uid) {
      return res.status(403).json({ success: false, message: 'Not allowed' });
    }

    await item.deleteOne();
    res.json({ success: true, message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Admin approval endpoint
router.patch('/:id/approval', protect, authorize('admin'), async (req, res) => {
  try {
    const { approvalStatus } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(approvalStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    const product = await Product.findByIdAndUpdate(req.params.id, { approvalStatus }, { new: true });
    if (!product) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, product });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
