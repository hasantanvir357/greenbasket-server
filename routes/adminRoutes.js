import express from 'express';
import Order from '../models/Order.js';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';

const router = express.Router();

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

// GET /api/admin/annual-report?year=2026
// Monthly + category order/revenue breakdown for the annual pie chart.
router.get('/annual-report', protect, authorizeRoles('admin'), async (req, res) => {
  try {
    const requestedYear = Number(req.query.year);
    const year =
      Number.isInteger(requestedYear) && requestedYear > 1970 && requestedYear < 2200
        ? requestedYear
        : new Date().getFullYear();

    const start = new Date(Date.UTC(year, 0, 1));
    const end = new Date(Date.UTC(year + 1, 0, 1));

    const orders = await Order.find({
      createdAt: { $gte: start, $lt: end },
    }).lean();

    const months = MONTHS.map((month, index) => ({
      month,
      monthNumber: index + 1,
      orders: 0,
      revenue: 0,
      items: 0,
    }));

    const categoryMap = new Map();
    let totalOrders = 0;
    let totalRevenue = 0;
    let totalItems = 0;
    let cancelledOrders = 0;

    for (const order of orders) {
      const createdAt = new Date(order.createdAt);
      const monthIndex = Number.isNaN(createdAt.getTime()) ? 0 : createdAt.getUTCMonth();
      const isCancelled = order.status === 'cancelled';
      const revenue = isCancelled ? 0 : Number(order.totalAmount) || 0;

      totalOrders += 1;
      if (isCancelled) cancelledOrders += 1;
      totalRevenue += revenue;
      months[monthIndex].orders += 1;
      months[monthIndex].revenue += revenue;

      for (const item of order.items || []) {
        const quantity = Number(item.quantity) || 0;
        const itemRevenue = isCancelled ? 0 : (Number(item.price) || 0) * quantity;
        const category = item.category || 'Other';

        totalItems += quantity;
        months[monthIndex].items += quantity;

        const entry = categoryMap.get(category) || {
          category,
          orders: 0,
          items: 0,
          revenue: 0,
        };
        entry.orders += 1;
        entry.items += quantity;
        entry.revenue += itemRevenue;
        categoryMap.set(category, entry);
      }
    }

    const categories = [...categoryMap.values()].sort((a, b) => b.revenue - a.revenue);

    return res.json({
      success: true,
      year,
      summary: {
        totalOrders,
        cancelledOrders,
        totalRevenue,
        totalItems,
      },
      months,
      categories,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to build annual report',
      error: error.message,
    });
  }
});

export default router;
