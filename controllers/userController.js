import User from '../models/User.js';

const ROLES = ['customer', 'manager', 'admin'];

// GET /api/users - admin: full user list + role counts
export const getUsers = async (req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 });

    const [customerCount, managerCount] = await Promise.all([
      User.countDocuments({ role: 'customer' }),
      // 'store_manager' kept so legacy accounts are still counted as managers
      User.countDocuments({ role: { $in: ['manager', 'store_manager'] } }),
    ]);

    return res.json({
      success: true,
      users,
      counts: {
        customer: customerCount,
        manager: managerCount,
        total: users.length,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch users',
      error: error.message,
    });
  }
};

// PATCH /api/users/:id/role - admin changes role (+ optional assignedStore)
export const updateUserRole = async (req, res) => {
  try {
    const { role, assignedStore } = req.body;

    if (!ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role' });
    }

    const update = { role };
    if (assignedStore !== undefined) {
      update.assignedStore = String(assignedStore).trim();
    }

    const user = await User.findByIdAndUpdate(req.params.id, update, {
      returnDocument: 'after',
      runValidators: true,
    }).select('-password');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    return res.json({ success: true, user });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to update role',
      error: error.message,
    });
  }
};

// DELETE /api/users/:id - admin removes a user (never themselves)
export const deleteUser = async (req, res) => {
  try {
    if (String(req.user._id) === String(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'You cannot delete your own account',
      });
    }

    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    return res.json({ success: true, message: 'User deleted' });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to delete user',
      error: error.message,
    });
  }
};
