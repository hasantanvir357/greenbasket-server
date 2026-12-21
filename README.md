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

## Environment Variables
Create a `.env` file in the root directory and configure:

```env
PORT=5000
MONGODB_URI=your_mongodb_connection_string
JWT_SECRET=your_jwt_secret_key
GOOGLE_CLIENT_ID=155768328172-5t68s78qk8u7avii7gh7u26nc22t23me.apps.googleusercontent.com
CLIENT_URL=[https://greenbasket-client-three.vercel.app](https://greenbasket-client-three.vercel.app)
NODE_ENV=production
Run Locally
Bash
git clone [https://github.com/hasantanvir357/greenbasket-server.git](https://github.com/hasantanvir357/greenbasket-server.git)
cd greenbasket-server
npm install
npm start
