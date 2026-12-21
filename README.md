# GreenBasket — Server API

Backend REST API for GreenBasket, a smart multi-branch grocery marketplace and delivery platform built with Node.js, Express, and MongoDB.

## Live & Repository Links
- Live API URL: https://your-server-url.onrender.com
- Client Live URL: https://your-client-url.vercel.app
- Client Repository: https://github.com/hasantanvir357/greenbasket-client
- Server Repository: https://github.com/hasantanvir357/greenBasket-server

## Purpose
Provides secure authentication, role-based access control (RBAC), branch-isolated product and order management, payment handling, MongoDB analytics aggregations, and an AI-powered bilingual grocery assistant.

## Key Features
- Authentication & RBAC: JWT-based auth supporting Customer, Store Manager, and Admin roles. Registration assigns Customer role with a required branch; only Admins can change roles or remove users.
- Branch Isolation: Store Managers can only view, create, edit, delete products and manage orders belonging to their assigned branch. Customers can browse products across all branches; Admins have full visibility.
- Product & Catalog Management: Full CRUD with support for external http(s) image URLs, legacy and updated category names, and atomic stock reservation ($gte: qty) with rollback on order placement so stock never goes negative.
- Order Lifecycle & Cancel Reasons: Orders transition cleanly across pending, confirmed, delivered, and cancelled statuses. Supports optional cancelReason (max 500 chars) persisted and returned on updates.
- Payment Integration: Handles Cash on Delivery (COD), Virtual Card, and Stripe/SSLCommerz checkout flows with /success, /fail, and /cancel callbacks.
- Bilingual AI Grocery Assistant: Built-in catalog fallback with Bangla, English, and typo-tolerant search, history trimming (last 8 messages), English-mode switching, Bangla unit formatting ("টি"), and demo support contact details.
- Dashboard Analytics: MongoDB aggregation pipelines generating dynamic KPI stats for Admin and Store Manager dashboards.

## Environment Variables (.env)
PORT=5000
MONGODB_URI=your_mongodb_connection_string
JWT_SECRET=your_jwt_secret
CLIENT_URL=https://your-client-url.vercel.app
GROQ_API_KEY=your_llm_api_key
STRIPE_SECRET_KEY=your_stripe_secret_key

## Main NPM Packages
- express
- mongoose
- cors
- dotenv
- jsonwebtoken
- bcryptjs
- stripe (or sslcommerz-lts)
- axios / groq-sdk (or @google/generative-ai)

## Local Setup
1. npm install
2. Configure .env with your credentials
3. node seedProducts.js (optional: seeds the catalog)
4. npm run dev (or npm start)
