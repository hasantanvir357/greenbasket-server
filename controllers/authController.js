import jwt from 'jsonwebtoken';
import User from '../models/User.js';

const DEFAULT_BRANCH = process.env.DEFAULT_BRANCH || 'Mirpur';
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();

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
  // 1. Prefer cryptographic verification via google-auth-library if installed
  try {
    const { OAuth2Client } = await import('google-auth-library');
    const client = new OAuth2Client(GOOGLE_CLIENT_ID || undefined);
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID || undefined,
    });
    const payload = ticket.getPayload();
    if (payload?.email && payload?.sub) return payload;
  } catch (err) {
    // Only fall back when the package is not installed; reject forged/expired tokens
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' && !String(err?.message).includes('Cannot find package')) {
      throw Object.assign(new Error('Invalid or expired Google credential token.'), { status: 401 });
    }
  }

  // 2. Fallback: verify via Google's tokeninfo endpoint, then safe JWT decode
  try {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!res.ok) {
      throw Object.assign(new Error('Invalid or expired Google credential token.'), { status: 401 });
    }
    const payload = await res.json();
    if (GOOGLE_CLIENT_ID && payload.aud && payload.aud !== GOOGLE_CLIENT_ID) {
      throw Object.assign(new Error('Google token audience mismatch (check GOOGLE_CLIENT_ID).'), { status: 401 });
    }
    return payload;
  } catch (err) {
    if (err?.status === 401) throw err;
    return decodeJwtPayload(credential);
  }
}

async function resolveDefaultBranch(requestedBranch) {
  const trimmed = String(requestedBranch || '').trim();
  if (trimmed) return trimmed;
  // Optionally fall back to the first active branch stored on any existing user/store
  const existing = await User.findOne({ assignedStore: { $exists: true, $ne: '' } })
    .select('assignedStore branch')
    .lean();
  return existing?.branch || existing?.assignedStore || DEFAULT_BRANCH;
}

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

    let email = (bodyEmail || '').trim().toLowerCase();
    let googleId = (bodyGoogleId || '').trim();
    let name = (bodyName || '').trim();
    let photoURL = (bodyPicture || bodyPhotoURL || '').trim();

    if (credential) {
      const payload = await verifyGoogleCredential(credential);
      if (payload) {
        email = (payload.email || email).trim().toLowerCase();
        googleId = (payload.sub || googleId).trim();
        name = (payload.name || name).trim();
        photoURL = (payload.picture || photoURL).trim();
      }
    }

    if (!email || !googleId) {
      return res.status(400).json({
        success: false,
        message: 'Email and googleId (or a valid Google credential) are required.',
      });
    }

    // 1. Existing user (matched by googleId or email) -> log in immediately even without branch
    let user = await User.findOne({ $or: [{ googleId }, { email }] });

    if (user) {
      if (user.isBanned) {
        return res.status(403).json({ success: false, message: 'This account has been suspended.' });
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
      if (dirty) await user.save();
    } else {
      // 2. New Google user -> assign optional branch or sensible default
      const assignedBranch = await resolveDefaultBranch(bodyBranch || bodyAssignedStore);
      user = await User.create({
        name: name || email.split('@')[0],
        email,
        googleId,
        photoURL,
        role: 'customer',
        branch: assignedBranch,
        assignedStore: assignedBranch,
        authProvider: 'google',
      });
    }

    const token = jwt.sign({ id: user._id, role: user.role, email: user.email }, process.env.JWT_SECRET, {
      expiresIn: '7d',
    });

    const safeUser = {
      _id: user._id,
      name: user.name,
      email: user.email,
      photoURL: user.photoURL || '',
      role: user.role,
      branch: user.branch || user.assignedStore || DEFAULT_BRANCH,
      assignedStore: user.assignedStore || user.branch || DEFAULT_BRANCH,
    };

    return res.status(200).json({
      success: true,
      message: 'Google authentication successful',
      token,
      user: safeUser,
    });
  } catch (error) {
    next(error);
  }
};
