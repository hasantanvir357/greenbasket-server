# GreenBasket — Backend API Server

A RESTful Node.js & Express backend powering the **GreenBasket** online grocery platform. It handles authentication (JWT + Google OAuth 2.0), branch-based inventory, user roles, order management, and MongoDB database operations—deployed serverlessly on Vercel.

## Live API
- **Base URL:** https://greenbasket-server-six.vercel.app
- **Frontend Client:** https://greenbasket-client-three.vercel.app
- **GitHub Repository:** https://github.com/hasantanvir357/greenbasket-server

## Tech Stack
- **Runtime & Framework:** Node.js, Express.js (ES Modules)
- **Database:** MongoDB with Mongoose
- **Authentication & Security:** JSON Web Tokens (JWT), HttpOnly Cookies (`gb_token`), bcryptjs, Google OAuth 2.0 ID token verification, CORS
- **Environment Management:** dotenv
- **Deployment:** Vercel (Serverless Functions)

## Key Features
- **Auth API:** Email/Password registration & login, unified Google Sign-In/Sign-Up (`POST /api/auth/google`), session check (`GET /api/auth/me`), and secure logout (`POST /api/auth/logout`).
- **Role-Based Access Control:** Middleware protection supporting Customer, Store Manager, and Admin roles.
- **Serverless Cold-Start Resilience:** Cached Mongoose connection awaited before `/api/*` route handlers execute.
- **CORS Protection:** Configured with explicit allowed origins (`localhost:3000`, production domain, and Vercel preview domains) with `credentials: true`.
- **Order & Cancellation Management:** Endpoints for placing orders, tracking status, and order cancellation with reason selection.


