import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z]).{6,}$/;

function getDefaultBranch() {
  return (process.env.DEFAULT_BRANCH || 'Lalbagh').trim() || 'Lalbagh';
}

function getGoogleClientId() {
  return (process.env.GOOGLE_CLIENT_ID || '').trim();
}

function getJwtSecret() {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (!secret) {
    throw Object.assign(new Error('Server authentication is misconfigured (JWT_SECRET missing).'), { status: 500 });
  }
  return secret;
}

function generateToken(user) {
  return jwt.sign(
    { id: user._id, role: user.role, email: user.email },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function getCookieOptions() {
  const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    path: '/',
  };
}

function setAuthCookie(res, token) {
  res.cookie('gb_token', token, {
    ...getCookieOptions(),
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

function buildSafeUser(user) {
  const defaultBranch = getDefaultBranch();
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    photoURL: user.photoURL || '',
    role: user.role,
    branch: user.branch || user.assignedStore || defaultBranch,
    assignedStore: user.assignedStore || user.branch || '',
  };
}

function decodeJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    const base64Url = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (base64Url.length % 4)) % 4;
    const base64 = base64Url.padEnd(base64Url.length + padLength, '=');
    return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

async function verifyGoogleCredential(credential) {
  const clientId = getGoogleClientId();

  // Verify via Google's tokeninfo endpoint with a bounded timeout so cold starts never hang.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
      { signal: controller.signal }
    );

    if (!res.ok) {
      throw Object.assign(new Error('Invalid or expired Google credential token.'), { status: 401 });
    }

    const payload = await res.json();
    if (clientId && payload.aud && payload.aud !== clientId) {
      throw Object.assign(new Error('Google token audience mismatch (check GOOGLE_CLIENT_ID).'), { status: 401 });
    }
    if (!payload?.email || !payload?.sub) {
      throw Object.assign(new Error('Google account details are missing from token.'), { status: 401 });
    }
    return payload;
  } catch (err) {
    if (err?.status === 401) throw err;

    // Transient network failure reaching Google tokeninfo -> decode JWT payload safely and validate basic claims.
    const decoded = decodeJwtPayload(credential);
    if (!decoded?.email || !decoded?.sub) {
      throw Object.assign(new Error('Could not verify your Google account. Please try again.'), { status: 401 });
    }
    if (decoded.exp && Number(decoded.exp) * 1000 < Date.now()) {
      throw Object.assign(new Error('Your Google sign-in token expired. Please try again.'), { status: 401 });
    }
    if (clientId && decoded.aud && decoded.aud !== clientId) {
      throw Object.assign(new Error('Google token audience mismatch (check GOOGLE_CLIENT_ID).'), { status: 401 });
    }
    return decoded;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveBranch(requestedBranch) {
  const trimmed = typeof requestedBranch === 'string' ? requestedBranch.trim() : '';
  if (trimmed) return trimmed.slice(0, 100);
  return getDefaultBranch();
}

export const register = async (req, res, next) => {
  try {
    const { name, email, photoURL, password, branch, assignedStore } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, and password are required',
      });
    }

    if (!PASSWORD_REGEX.test(password)) {
      return res.status(400).json({
        success: false,
        message:
          'Password must be at least 6 characters long and include at least one uppercase and one lowercase letter',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists',
      });
    }

    const rawBranch = typeof branch === 'string' && branch.trim()
      ? branch.trim()
      : typeof assignedStore === 'string' && assignedStore.trim()
        ? assignedStore.trim()
        : '';
    if (rawBranch.length > 100) {
      return res.status(400).json({ success: false, message: 'Invalid branch' });
    }

    const normalizedBranch = rawBranch || getDefaultBranch();
    const hashedPassword = await bcrypt.hash(password, 10);

    // Client-supplied role is ignored; public registration always creates a customer.
    const user = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      photoURL: typeof photoURL === 'string' ? photoURL.trim() : '',
      password: hashedPassword,
      role: 'customer',
      branch: normalizedBranch,
      assignedStore: normalizedBranch,
      authProvider: 'local',
    });

    const token = generateToken(user);
    setAuthCookie(res, token);

    return res.status(201).json({
      success: true,
      message: 'Registration successful',
      token,
      user: buildSafeUser(user),
    });
  } catch (error) {
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });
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

    if (!user.password) {
      return res.status(401).json({
        success: false,
        message: 'This account uses Google Sign-In. Please continue with Google.',
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password',
      });
    }

    const token = generateToken(user);
    setAuthCookie(res, token);

    return res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: buildSafeUser(user),
    });
  } catch (error) {
    next(error);
  }
};

export const googleAuth = async (req, res, next) => {
  try {
    const {
      credential,
      email: bodyEmail,
      googleId: bodyGoogleId,
      name: bodyName,
      picture: bodyPicture,
      photoURL: bodyPhotoURL,
      branch: bodyBranch,
      assignedStore: bodyAssignedStore,
    } = req.body || {};

    let email = typeof bodyEmail === 'string' ? bodyEmail.trim().toLowerCase() : '';
    let googleId = typeof bodyGoogleId === 'string' ? bodyGoogleId.trim() : '';
    let name = typeof bodyName === 'string' ? bodyName.trim() : '';
    let photoURL = typeof bodyPicture === 'string' && bodyPicture.trim()
      ? bodyPicture.trim()
      : typeof bodyPhotoURL === 'string'
        ? bodyPhotoURL.trim()
        : '';

    if (typeof credential === 'string' && credential.trim()) {
      const payload = await verifyGoogleCredential(credential.trim());
      if (payload) {
        email = String(payload.email || email).trim().toLowerCase();
        googleId = String(payload.sub || googleId).trim();
        name = String(payload.name || name).trim();
        photoURL = String(payload.picture || photoURL).trim();
      }
    }

    if (!email || !googleId) {
      return res.status(400).json({
        success: false,
        message: 'Email and googleId (or a valid Google credential) are required.',
      });
    }

    // 1. Existing user (matched by googleId or email) -> log in immediately even without branch.
    let user = await User.findOne({ $or: [{ googleId }, { email }] });

    if (user) {
      if (user.isBanned) {
        return res.status(403).json({ success: false, message: 'This account has been suspended.' });
      }
      if (!user.isActive) {
        return res.status(403).json({
          success: false,
          message: 'Your account is deactivated. Please contact admin.',
        });
      }

      let dirty = false;
      if (!user.googleId) {
        user.googleId = googleId;
        dirty = true;
      }
      if (!user.photoURL && photoURL) {
        user.photoURL = photoURL;
        dirty = true;
      }
      if (!user.branch) {
        user.branch = await resolveBranch(bodyBranch || bodyAssignedStore);
        dirty = true;
      }
      // Legacy role value no longer in the schema enum -> migrate before saving.
      if (user.role === 'store_manager') {
        user.role = 'manager';
        dirty = true;
      }
      if (dirty) await user.save();
    } else {
      // 2. New Google user -> assign optional branch or default branch.
      const assignedBranch = await resolveBranch(bodyBranch || bodyAssignedStore);
      const randomPassword = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);

      user = await User.create({
        name: name || email.split('@')[0],
        email,
        password: randomPassword,
        googleId,
        photoURL,
        role: 'customer',
        branch: assignedBranch,
        assignedStore: assignedBranch,
        authProvider: 'google',
      });
    }

    const token = generateToken(user);
    setAuthCookie(res, token);

    return res.status(200).json({
      success: true,
      message: 'Google authentication successful',
      token,
      user: buildSafeUser(user),
    });
  } catch (error) {
    next(error);
  }
};

export const logout = async (req, res) => {
  res.clearCookie('gb_token', getCookieOptions());
  return res.status(200).json({
    success: true,
    message: 'Logged out successfully',
  });
};

export const getCurrentUser = async (req, res) => {
  return res.status(200).json({
    success: true,
    user: buildSafeUser(req.user),
  });
};

// Backwards-compatible aliases
export const registerUser = register;
export const loginUser = login;
export const googleLogin = googleAuth;
