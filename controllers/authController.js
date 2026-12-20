import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z]).{6,}$/;

const generateToken = (userId, role) => {
  return jwt.sign({ id: userId, role }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

export const registerUser = async (req, res) => {
  try {
    const { name, email, photoURL, password, branch } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, and password are required',
      });
    }

    if (!passwordRegex.test(password)) {
      return res.status(400).json({
        success: false,
        message:
          'Password must be at least 6 characters long and include at least one uppercase and one lowercase letter',
      });
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists',
      });
    }

    // Client-supplied role is ignored; public registration always creates a customer.
    const normalizedRole = 'customer';
    const trimmedBranch = typeof branch === 'string' ? branch.trim() : '';
    if (trimmedBranch.length > 100) {
      return res.status(400).json({ success: false, message: 'Invalid branch' });
    }
    const normalizedBranch = trimmedBranch || 'Lalbagh';

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      photoURL: photoURL?.trim() || '',
      password: hashedPassword,
      role: normalizedRole,
      branch: normalizedBranch,
      assignedStore: '',
    });

    res.status(201).json({
      success: true,
      message: 'Registration successful',
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        photoURL: user.photoURL,
        role: user.role,
        branch: user.branch,
        assignedStore: user.assignedStore,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Registration failed',
      error: error.message,
    });
  }
};

export const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required',
      });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password',
      });
    }

    if (user.isBanned) {
      return res.status(403).json({
        success: false,
        message: 'Account is banned',
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Your account is deactivated. Please contact admin.',
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password',
      });
    }

    const token = generateToken(user._id, user.role);

    res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        photoURL: user.photoURL,
        role: user.role,
        branch: user.branch || 'Lalbagh',
        assignedStore: user.assignedStore,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Login failed',
      error: error.message,
    });
  }
};

export const googleLogin = async (req, res) => {
  try {
    const { email, name, photoURL, googleId } = req.body;

    if (!email || !googleId) {
      return res.status(400).json({
        success: false,
        message: 'Email and googleId are required',
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    let user = await User.findOne({
      $or: [{ email: normalizedEmail }, { googleId }],
    });

    if (!user) {
      // Password is schema-required but unused for Google accounts
      const randomPassword = await bcrypt.hash(Math.random().toString(36).slice(2), 10);
      user = await User.create({
        name: (name || normalizedEmail.split('@')[0]).trim(),
        email: normalizedEmail,
        photoURL: photoURL?.trim() || '',
        password: randomPassword,
        googleId,
        role: 'customer',
      });
    } else if (!user.googleId) {
      // Existing account: link Google id, keep existing role
      user.googleId = googleId;
      if (!user.photoURL && photoURL) user.photoURL = photoURL.trim();
      // Legacy role value no longer in the schema enum -> migrate on write
      if (user.role === 'store_manager') user.role = 'manager';
      await user.save();
    }

    if (user.isBanned) {
      return res.status(403).json({
        success: false,
        message: 'Account is banned',
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Your account is deactivated. Please contact admin.',
      });
    }

    const token = generateToken(user._id, user.role);

    res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        photoURL: user.photoURL,
        role: user.role,
        branch: user.branch || 'Lalbagh',
        assignedStore: user.assignedStore,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Google login failed',
      error: error.message,
    });
  }
};

export const getCurrentUser = async (req, res) => {
  res.status(200).json({
    success: true,
    user: req.user,
  });
};
