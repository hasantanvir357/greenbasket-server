import express from 'express';
import Product from '../models/Product.js';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import { getProducts, getProductById, getMyProducts } from '../controllers/productController.js';

const router = express.Router();

// Public catalog: seed (data/products.json) + database products
router.get('/', getProducts);

// Manager: their own products (must be registered before '/:id')
// ('store_manager' accepted for accounts created before the role rename)
router.get('/mine', protect, authorizeRoles('manager', 'store_manager', 'admin'), getMyProducts);

router.get('/:id', getProductById);

// Manager creates product -> always starts as 'pending'
router.post('/', protect, authorizeRoles('manager', 'store_manager', 'admin'), async (req, res) => {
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
router.put('/:id', protect, authorizeRoles('manager', 'store_manager', 'admin'), async (req, res) => {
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
      { returnDocument: 'after' }
    );
    res.json({ success: true, product: updated });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/:id', protect, authorizeRoles('manager', 'store_manager', 'admin'), async (req, res) => {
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
router.patch('/:id/approval', protect, authorizeRoles('admin'), async (req, res) => {
  try {
    const { approvalStatus } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(approvalStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    const product = await Product.findByIdAndUpdate(req.params.id, { approvalStatus }, { returnDocument: 'after' });
    if (!product) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, product });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

export default router;
