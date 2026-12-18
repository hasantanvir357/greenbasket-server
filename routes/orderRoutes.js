import express from 'express';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import {
  createOrder,
  getMyOrders,
  getManagerOrders,
  getAllOrders,
  cancelOrder,
  updateOrderStatus,
  deleteOrder,
} from '../controllers/orderController.js';

const router = express.Router();

// Admin: every order
router.get('/', protect, authorizeRoles('admin'), getAllOrders);

// Customer: own order history ('my-orders' kept as an alias for older clients)
router.get('/my', protect, getMyOrders);
router.get('/my-orders', protect, getMyOrders);

// Manager: orders containing their storeName or managerId
// ('store_manager' accepted for accounts created before the role rename)
router.get(
  '/manager',
  protect,
  authorizeRoles('manager', 'store_manager', 'admin'),
  getManagerOrders
);

// Customer: place an order (managers/admins are rejected with 403 in the controller)
router.post('/', protect, createOrder);

// Owner cancels a pending/confirmed order and stock is restored
router.patch('/:id/cancel', protect, cancelOrder);

// Admin: fulfilment status updates
router.patch('/:id/status', protect, authorizeRoles('admin'), updateOrderStatus);

// Admin: delete an order
router.delete('/:id', protect, authorizeRoles('admin'), deleteOrder);

export default router;
