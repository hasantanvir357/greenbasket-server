import express from 'express';
import Product from '../models/Product.js';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import {
  getProducts,
  getProductById,
  getMyProducts,
  loadSeedProducts,
} from '../controllers/productController.js';

const router = express.Router();

const APPROVAL_STATUSES = ['pending', 'approved', 'rejected'];
const PRODUCT_FIELDS = [
  'name',
  'description',
  'category',
  'storeName',
  'unit',
  'price',
  'discountPrice',
  'stock',
  'image',
  'isFeatured',
  'approvalStatus',
];
const MAX_IMAGE_LENGTH = 2_000_000;
const DATA_IMAGE_REGEX = /^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i;
const LOCAL_IMAGE_PATH_REGEX = /^\/products\/\S+$/;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// image is optional: an http(s) URL (any host), a /products/... local path,
// an image data-URI, or an empty string. The value is never rewritten.
const isValidImage = (value) => {
  if (typeof value !== 'string' || value.length > MAX_IMAGE_LENGTH) return false;
  if (value === '') return true;
  if (DATA_IMAGE_REGEX.test(value) || LOCAL_IMAGE_PATH_REGEX.test(value)) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

const productInput = (body = {}) => {
  const input = {};
  for (const field of PRODUCT_FIELDS) {
    if (body[field] !== undefined) input[field] = body[field];
  }
  // Category is passed through unchanged; both legacy and current names are accepted:
  // Vegetables, Fruits, Seasonal Fruits, Fish, Meats, Fish & Meat, Eggs, Milk, Dairy Products, Spices.
  if (input.image !== undefined && !isValidImage(input.image)) {
    throw badRequest('image must be a valid http(s) URL, /products/... path, or image data-URI');
  }
  if (input.approvalStatus !== undefined && !APPROVAL_STATUSES.includes(input.approvalStatus)) {
    throw badRequest('Invalid approvalStatus');
  }
  return input;
};

const isObjectId = (id) => /^[0-9a-fA-F]{24}$/.test(String(id));
const productFilter = (id) => (isObjectId(id) ? { _id: id } : { seedId: id });

// Accept an ObjectId or a seedId (e.g. gb-veg-01) without casting the latter.
const findProduct = (id) => {
  if (isObjectId(id)) return Product.findById(id);
  if (loadSeedProducts().some((p) => p.id === id || p.seedId === id)) {
    return Product.findOne({ seedId: id });
  }
  return Promise.resolve(null);
};

const sendError = (res, err) =>
  res.status(err.status || 400).json({ success: false, message: err.message });

// Public catalog: seed (data/products.json) + database products
router.get('/', getProducts);

// Manager: their own products (must be registered before '/:id')
// ('store_manager' accepted for accounts created before the role rename)
router.get('/mine', protect, authorizeRoles('manager', 'store_manager', 'admin'), getMyProducts);

router.get('/:id', getProductById);

// Manager creates product -> pending until an admin approves it
router.post('/', protect, authorizeRoles('manager', 'store_manager', 'admin'), async (req, res) => {
  try {
    const input = productInput(req.body);
    const isAdmin = req.user.role === 'admin';
    const createdBy = req.user._id || req.user.id;
    const branch = req.user.branch || 'Lalbagh';
    const product = await Product.create({
      ...input,
      managerId: createdBy,
      createdBy,
      branch,
      storeName: req.body.storeName || req.user.assignedStore || 'GreenBasket Store',
      approvalStatus: isAdmin ? input.approvalStatus || 'approved' : 'pending',
    });
    res.status(201).json({ success: true, product });
  } catch (err) {
    sendError(res, err);
  }
});

// Manager edits/deletes ONLY their own product; Admin can edit/delete any
const updateProduct = async (req, res) => {
  try {
    const item = await findProduct(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Not found' });

    const uid = String(req.user._id || req.user.id);
    const sameBranch = !item.branch || item.branch === (req.user.branch || 'Lalbagh');
    if (req.user.role !== 'admin' && (String(item.managerId) !== uid || !sameBranch)) {
      return res.status(403).json({ success: false, message: 'Not allowed' });
    }

    const input = productInput(req.body);
    const approvalStatus =
      req.user.role === 'admin'
        ? input.approvalStatus || item.approvalStatus || 'approved'
        : 'pending';

    const updated = await Product.findByIdAndUpdate(
      item._id,
      { ...input, approvalStatus },
      { returnDocument: 'after', runValidators: true }
    );
    return res.json({ success: true, product: updated });
  } catch (err) {
    return sendError(res, err);
  }
};

router.put('/:id', protect, authorizeRoles('manager', 'store_manager', 'admin'), updateProduct);
router.patch('/:id', protect, authorizeRoles('manager', 'store_manager', 'admin'), updateProduct);

router.delete('/:id', protect, authorizeRoles('manager', 'store_manager', 'admin'), async (req, res) => {
  try {
    const item = await findProduct(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Not found' });

    const uid = String(req.user._id || req.user.id);
    const sameBranch = !item.branch || item.branch === (req.user.branch || 'Lalbagh');
    if (req.user.role !== 'admin' && (String(item.managerId) !== uid || !sameBranch)) {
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
    if (!APPROVAL_STATUSES.includes(approvalStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    const product = await Product.findOneAndUpdate(
      productFilter(req.params.id),
      { approvalStatus },
      { returnDocument: 'after', runValidators: true }
    );
    if (!product) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, product });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

export default router;
