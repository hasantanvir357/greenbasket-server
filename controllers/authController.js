import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z]).{6,}$/;

const generateToken = (userId, role) => {
  return jwt.sign({ id: userId, role }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

class GoogleAuthError extends Error {
  constructor(message, status = 401) {
    super(message);
    this.status = status;
  }
}

const normalizeBranchValue = (value, fallback = 'Lalbagh') => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed.slice(0, 100) : fallback;
};

/** Verify a Google ID token with Google's tokeninfo endpoint (no extra deps). */
const verifyGoogleCredential = async (credential) => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) {
    throw new GoogleAuthError('Google sign-in is not configured on the server.', 500);
  }

  let response;
  try {
    response = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
    );
  } catch {
    throw new GoogleAuthError('Could not verify your Google account. Please try again.', 503);
  }

  if (!response.ok) {
    throw new GoogleAuthError('Google could not verify this sign-in. Please try again.');
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new GoogleAuthError('Google verification failed. Please try again.');
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(clientId)) {
    throw new GoogleAuthError('This Google account is not authorized for GreenBasket.');
  }
  if (!payload.email || !payload.sub) {
    throw new GoogleAuthError('Google account details are missing. Please try again.');
  }

  return {
    email: payload.email,
    googleId: payload.sub,
    name: typeof payload.name === 'string' ? payload.name : '',
    picture: typeof payload.picture === 'string' ? payload.picture : '',
  };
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
    const body = req.body || {};
    const { credential, branch, assignedStore, email, googleId, name, photoURL, picture } = body;

    // New clients send the signed credential; older ones send decoded fields.
    const profile =
      typeof credential === 'string' && credential.trim()
        ? await verifyGoogleCredential(credential.trim())
        : {};

    const normalizedEmail = String(profile.email || email || '').trim().toLowerCase();
    const normalizedGoogleId = String(profile.googleId || googleId || '').trim();

    if (!normalizedEmail || !normalizedGoogleId) {
      return res.status(400).json({
        success: false,
        message: 'Google account details are missing. Please try again.',
      });
    }

    const requestedBranch = normalizeBranchValue(branch || assignedStore);
    const displayName = String(profile.name || name || normalizedEmail.split('@')[0]).trim();
    const displayPhoto = String(profile.picture || picture || photoURL || '').trim();

    let user = await User.findOne({
      $or: [{ email: normalizedEmail }, { googleId: normalizedGoogleId }],
    });

    if (!user) {
      // Password is schema-required but unused for Google accounts.
      const randomPassword = await bcrypt.hash(Math.random().toString(36).slice(2), 10);
      user = await User.create({
        name: displayName,
        email: normalizedEmail,
        photoURL: displayPhoto,
        password: randomPassword,
        googleId: normalizedGoogleId,
        role: 'customer',
        branch: requestedBranch,
        assignedStore: requestedBranch,
      });
    } else {
      // Existing account: log in without re-validating a branch the client omitted.
      let changed = false;
      if (!user.googleId) {
        user.googleId = normalizedGoogleId;
        changed = true;
      }
      if (!user.photoURL && displayPhoto) {
        user.photoURL = displayPhoto;
        changed = true;
      }
      if (!user.branch) {
        user.branch = requestedBranch;
        changed = true;
      }
      if (!user.assignedStore && requestedBranch) {
        user.assignedStore = requestedBranch;
        changed = true;
      }
      // Legacy role value no longer in the schema enum -> migrate on write.
      if (user.role === 'store_manager') {
        user.role = 'manager';
        changed = true;
      }
      if (changed) await user.save();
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
    const isProduction = process.env.NODE_ENV === 'production';
    res.cookie('gb_token', token, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? 'none' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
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
    if (error instanceof GoogleAuthError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Google sign-in failed. Please try again.',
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
