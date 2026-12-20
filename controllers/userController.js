import User from '../models/User.js';

const ROLES = ['customer', 'manager', 'admin'];

const MAX_NAME_LENGTH = 100;
const MAX_PHOTO_URL_LENGTH = 5000; // long enough for small base64 avatars
const DATA_URI_REGEX = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/i;

// photoURL must be an http(s) URL or an image data-URI, within the size limit
const isValidPhotoURL = (value) => {
  if (typeof value !== 'string' || value.length > MAX_PHOTO_URL_LENGTH) return false;
  if (DATA_URI_REGEX.test(value)) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

// PATCH /api/users/me (+ alias /api/users/profile) - any role updates own profile
export const updateMyProfile = async (req, res) => {
  try {
    const { name, photoURL } = req.body || {};

    if (name === undefined && photoURL === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Provide at least one field to update: name or photoURL',
      });
    }

    const update = {};

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Name must be a non-empty string',
        });
      }
      const trimmedName = name.trim().replace(/\s+/g, ' ');
      if (trimmedName.length > MAX_NAME_LENGTH) {
        return res.status(400).json({
          success: false,
          message: `Name must be at most ${MAX_NAME_LENGTH} characters`,
        });
      }
      update.name = trimmedName;
    }

    if (photoURL !== undefined) {
      // Empty string clears the photo; anything else must be a valid URL/data-URI
      if (photoURL !== '' && !isValidPhotoURL(photoURL)) {
        return res.status(400).json({
          success: false,
          message: 'photoURL must be a valid http(s) URL or image data-URI (max 5000 characters)',
        });
      }
      update.photoURL = typeof photoURL === 'string' ? photoURL.trim() : photoURL;
    }

    const user = await User.findByIdAndUpdate(req.user._id, update, {
      returnDocument: 'after',
      runValidators: true,
    }).select('-password');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    return res.json({ success: true, message: 'Profile updated', user });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Failed to update profile',
      error: error.message,
    });
  }
};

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
    if (String(req.user._id || req.user.id) === String(req.params.id)) {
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


