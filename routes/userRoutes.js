import express from 'express';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import {
  getUsers,
  updateUserRole,
  deleteUser,
  updateMyProfile,
  updateUserStatus,
  banUser,
} from '../controllers/userController.js';

const router = express.Router();

// Any logged-in role (customer/manager/admin): update own name + photoURL
router.patch('/me', protect, updateMyProfile);
router.patch('/profile', protect, updateMyProfile);

// Admin: users list + customer/manager counts
router.get('/', protect, authorizeRoles('admin'), getUsers);

// Admin: change a user's role (and optionally their assigned store)
router.patch('/:id/role', protect, authorizeRoles('admin'), updateUserRole);

// Admin: ban or update a user's status (self-ban is blocked in the controllers)
router.patch('/:id/status', protect, authorizeRoles('admin'), updateUserStatus);
router.patch('/:id/ban', protect, authorizeRoles('admin'), banUser);
router.delete('/:id/ban', protect, authorizeRoles('admin'), banUser);

// Admin: delete a user (self-deletion is blocked in the controller)
router.delete('/:id', protect, authorizeRoles('admin'), deleteUser);

export default router;
