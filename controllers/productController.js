import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Product from '../models/Product.js';

const dataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../data/products.json');

export const loadSeedProducts = () => {
  try {
    return JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  } catch {
    return [];
  }
};

// Same shape for seed (JSON) and database products
const normalize = (p) => {
  const o = p.toObject ? p.toObject() : p;
  return {
    id: o.id || String(o._id),
    name: o.name,
    category: o.category,
    storeName: o.storeName,
    unit: o.unit,
    price: o.price,
    discountPrice: o.discountPrice ?? null,
    stock: o.stock ?? 0,
    image: o.image,
    description: o.description,
    isFeatured: Boolean(o.isFeatured),
    approvalStatus: o.approvalStatus || 'approved',
    createdAt: o.createdAt || null,
  };
};

export const getProducts = async (req, res) => {
  try {
    const {
      search = '',
      category = '',
      store = '',
      minPrice,
      maxPrice,
      inStock,
      featured,
      discounted,
      includeAll,
      page = 1,
      limit = 8,
    } = req.query;

    let dbProducts = [];
    try {
      dbProducts = await Product.find();
    } catch {
      dbProducts = []; // DB unavailable: serve seed data only
    }

    // Pre-seeded items are part of the active catalog; never put them in an approval queue.
    const seedItems = loadSeedProducts().map((p) => ({ ...p, approvalStatus: 'approved' }));
    const seedIds = new Set(seedItems.map((p) => p.id));
    dbProducts = dbProducts.filter((p) => !seedIds.has(p.seedId)); // avoid seeded duplicates
    let items = [...seedItems, ...dbProducts].map(normalize);

    if (includeAll !== 'true') {
      items = items.filter((p) => p.approvalStatus === 'approved');
    }

    if (category && category !== 'All') {
      const cat = category.trim().toLowerCase();
      items = items.filter((p) => (p.category || '').toLowerCase() === cat);
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      items = items.filter((p) =>
        `${p.name} ${p.description} ${p.category}`.toLowerCase().includes(q)
      );
    }

    if (store) {
      const s = store.trim().toLowerCase();
      items = items.filter((p) => (p.storeName || '').toLowerCase().includes(s));
    }

    if (minPrice !== undefined && minPrice !== '') {
      items = items.filter((p) => p.price >= Number(minPrice));
    }
    if (maxPrice !== undefined && maxPrice !== '') {
      items = items.filter((p) => p.price <= Number(maxPrice));
    }
    if (inStock === 'true') items = items.filter((p) => p.stock > 0);
    if (featured === 'true') items = items.filter((p) => p.isFeatured);
    if (discounted === 'true') items = items.filter((p) => p.discountPrice > 0);

    items.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Number(limit) || 8);
    const total = items.length;
    const products = items.slice((pageNum - 1) * limitNum, pageNum * limitNum);

    res.status(200).json({
      success: true,
      products,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch products',
      error: error.message,
    });
  }
};

export const getProductById = async (req, res) => {
  try {
    const seed = loadSeedProducts().find((p) => p.id === req.params.id);
    if (seed) {
      return res.status(200).json({ success: true, product: normalize(seed) });
    }

    const product = await Product.findById(req.params.id);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found',
      });
    }

    res.status(200).json({
      success: true,
      product: normalize(product),
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'Invalid product ID or server error',
      error: error.message,
    });
  }
};

// GET /api/products/mine - products owned by the logged-in manager (branch-scoped)
export const getMyProducts = async (req, res) => {
  try {
    const uid = req.user._id || req.user.id;
    const filter =
      req.user.role === 'admin'
        ? {}
        : { branch: req.user.branch || 'Lalbagh', createdBy: uid };
    const products = await Product.find(filter).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      products: products.map((p) => ({
        ...normalize(p),
        managerId: p.managerId ? String(p.managerId) : '',
        createdBy: p.createdBy ? String(p.createdBy) : '',
        branch: p.branch || '',
        seedId: p.seedId || null,
      })),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch your products',
      error: error.message,
    });
  }
};
