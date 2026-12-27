# RewardsHub - Backend

> RewardsHub is a universal platform for rewards and loyalty programs between businesses and clients.
> Businesses create a RewardsHub account and configure their custom rewards and points systems.
> Clients use the app to generate a unique QR ID code, which will be used by businesses to accumulate points in the client's profile.
> Clients can see all the businesses registered in the platform, labeled as `visited`, not `visited` and `rewards available`.

> This project sets up endpoints and a backend structure with the objective to be used by both a web app and a mobile app.

---

## Tech stack

- Node.js
- Express
- TypeScript
- MongoDB (mongoose)

---

## Project Structure

```md
├── src/
│ ├── controllers/
│ ├── db/
│ ├── middleware/
│ ├── models/
│ ├── routes/
│ ├── services/
│ ├── types/
│ └── index.ts
├── tests/
├── jest.config.cjs
├── package-lock.json
├── package.json
├── README.md
└── tsconfig.json
```

---

## User Flows

### Business

1. Registers/logs in with a business account.
2. Configure customs rewards and points system.
3. Opens scanner on app.
4. Inputs check's price.
5. Scans clients QR code.

### Clients

1. Registers/logs in with a client account.
2. Opens QR code.
3. See rewards, visited businesses, and not visited businesses.

---

## 🚀 Deployment

This project is ready to be deployed on **Render.com** with MongoDB Atlas.

### Quick Deploy

1. **Prepare for deployment:**
   ```bash
   npm run verify-deployment
   ```

2. **Follow the deployment guide:**
   See [DEPLOYMENT.md](./DEPLOYMENT.md) for detailed step-by-step instructions.

### Environment Variables

Copy `.env.example` to `.env` and configure:

```bash
cp .env.example .env
```

Required variables:
- `MONGO_URI` - MongoDB connection string
- `JWT_SECRET` - Secret for JWT tokens (in production the server refuses to start without it)
- `JWT_REFRESH_SECRET` - Secret for refresh tokens
- `ADMIN_SECRET` - Secret for internal endpoints (`x-admin-secret` header); they reject every request without it
- `LIFETIME_ACCESS_CODE` - Code required for the lifetime plan (activation and checkout); no code works without it
- `TRIAL_PROMO_CODES` - Comma-separated codes that give a 60-day trial instead of 30 on the first subscription; empty means no code works
- `PLATFORM_ADMIN_UIDS` - Comma-separated Firebase uids allowed into `/platform-admin/*`; nobody gets in without it
- `TRUST_PROXY_HOPS` - Number of proxies in front of the server (optional; the platform panel shows the right value)
- `ALLOWED_ORIGINS` - Comma-separated list of allowed frontend URLs
- `EMAIL_USER` - Email account for sending emails
- `EMAIL_PASSWORD` - Email password or App Password (for Gmail)
- `EMAIL_FROM` - Email address that appears as sender
- `FRONTEND_URL` - Frontend URL for email verification links

**📧 Email Setup (Gmail):** See [GMAIL_SETUP.md](./GMAIL_SETUP.md) for quick Gmail configuration.

---

## 💻 Development

### Installation

```bash
# Install dependencies
npm install

# Copy environment variables
cp .env.example .env
# Edit .env with your local configuration
```

### Running Locally

```bash
# Development mode with hot reload
npm run dev

# Build for production
npm run build

# Run production build
npm start
```

### Testing

```bash
# Run tests
npm test

# Type checking
npm run typecheck

# Linting
npm run lint
```

---

## 📚 API Documentation

See [POSTMAN_GUIDE.md](./POSTMAN_GUIDE.md) for detailed API documentation and testing guide.

### Base Endpoints

- **Health Check**: `GET /health`
- **Authentication**: `/auth/*`
- **Business**: `/business/*`
- **Systems**: `/systems/*`
- **Rewards**: `/rewards/*`
- **User Points**: `/user-points/*`
- **Transactions**: `/transactions/*`
- **Feature flags**: `GET /flags?app=client_app&platform=ios&version=1.2.3` (public, optional session)
- **Home card**: `GET /home-card?platform=ios` (public)
- **Platform admin**: `/platform-admin/*` (Google account listed in `PLATFORM_ADMIN_UIDS`)

### Feature flags

A flag turns on or off code that is already deployed. Defaults live in `src/config/featureFlags.ts`; changes made from the panel are stored in `featureFlags` and logged in `platformAuditLog`. Any endpoint behind a flag must also call `isFlagEnabled()`: hiding a button does not disable a feature. Remove a flag once its feature is on for everyone.

### Platform metrics

`/platform-admin/summary`, `/timeseries`, `/attention`, `/businesses`, `/customers` and `/audit` feed the panel. Read this before changing them:

- Accounts marked `isInternal` are left out unless `?includeInternal=true`.
- Days start at midnight in Mexico City, not UTC (`src/helpers/mexicoTime.ts`).
- `membershipStatus` stores Stripe trials as `active`. Use `subscriptionState()` to tell a trial from a paying business.
- `isVerified` is true for every new account. Email verification comes from Firebase.
- Redemptions are stored with type `subtract`, not `redeem`.
- Opening a customer's detail is logged in `platformAuditLog`.

`npm run backfill-stripe-status` fills `stripeStatus` and `trialEnd` on subscriptions created before 1.2.0. It only prints what it would change; add `-- --apply --db=NAME` to save.

### Blocking accounts

`POST /platform-admin/accounts/:type/:id/block` and `/unblock` (`type`: `customer` or `business`) need a `reason`, which stays internal.

- The block lives in `block`, not in the business `status`. `status` follows the subscription, so a payment would undo the block.
- Any signed-in request gets 401 `ACCOUNT_BLOCKED`; `/auth/refresh`, `/auth/login` and `/auth/cashier-login` get 403 with the same code. The web and the apps rely on exactly these responses.
- New public queries over businesses must include `NOT_BLOCKED` (`src/helpers/accountBlock.ts`).
- `pauseBilling: true` also pauses the Stripe subscription, and unblocking resumes it. `billingFailed: true` means the block was saved but Stripe failed: repeat the request to try again.
- `SUPPORT_EMAIL` sets the contact shown to a blocked account.

`POST /platform-admin/businesses/:id/temporary-pin` emails the business a new temporary admin PIN.

### Messages

- `GET /platform-admin/emails` lists every email sent through `sendEmail()`, for 90 days. A new kind of email needs its own type in `src/models/emailLog.model.ts`. Never store the subject or the body: they carry PINs and reset links.
- `accepted` means the mail server took the email, not that it arrived. Password resets requested on the website are sent by Firebase and do not appear.
- `GET /platform-admin/pushes` lists the totals of each send, without recipients.
- `/platform-admin/cards` manages the card on the customer app's home screen. Days are Mexico City days, the last one included. Two active cards cannot share dates and platform. Links must be `https`.


---

## 📁 Additional Documentation

- [Deployment Guide](./DEPLOYMENT.md) - Deploy to Render.com
- [CORS Setup Guide](./CORS_SETUP.md) - Configure CORS for frontend integration
- [Postman Testing Guide](./POSTMAN_GUIDE.md) - API testing with Postman
- [Nodemailer Setup Guide](./NODEMAILER_SETUP.md) - Email configuration with Nodemailer
- [Email Verification Guide](./EMAIL_VERIFICATION_SUMMARY.md) - Email verification system
- [Environment Variables](./.env.example) - Required configuration

---

## 🔒 Security

- JWT-based authentication
- Password hashing with bcrypt
- Helmet.js for security headers
- CORS configuration for production
- Environment-based configuration

---

## 📝 License

ISC
