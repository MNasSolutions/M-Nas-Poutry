# M Nas Poultry

**M Nas Poultry** is a poultry farm management platform by **M Nas Solutions**. It is designed to help poultry farmers organise farm operations, record daily activity, monitor stock, track finances, and review farm performance from one workspace.

Live application: https://mnaspoultry.vercel.app

## Features

- **Farm and flock records** — manage poultry batches and record flock activity.
- **Daily farm records** — track feed consumption, mortality, weight, and medication.
- **Feed and inventory management** — maintain feed and stock records, with warehouse features available according to subscription.
- **Expenses and sales** — record farm costs and sales.
- **Reports and analysis** — review flock, inventory, and financial performance.
- **Subscriptions** — Starter, Growth, and Business plans with weekly, monthly, and yearly billing options.
- **Online payments** — Paystack checkout with server-side payment verification; manual payment options may also be configured by the administrator.
- **AI assistant** — poultry-management guidance based on the information supplied by the user. It does not replace professional veterinary advice.
- **Offline support** — supports local record entry and synchronisation when connectivity returns.
- **Administration** — Super Admin controls for plans, subscriptions, users, and payment settings.

Features and availability may depend on the user's account, subscription, and current deployment configuration.

## Technology

- React and Vite
- JavaScript
- Node.js serverless API routes
- Neon PostgreSQL
- Vercel hosting and deployment
- Vercel AI Gateway for the AI assistant
- Paystack for online payments

## Getting started

### Requirements

- Node.js (use a current supported LTS release)
- npm
- Access to the required project environment variables and services

### Install dependencies

```bash
npm install
```

### Configure environment variables

Create a local `.env.local` file for development and configure the equivalent variables in the Vercel project settings for deployment.

The application uses PostgreSQL connection variables supplied by the database integration, including `POSTGRES_URL`. Depending on the enabled features, it may also require:

- `SUPER_ADMIN_EMAIL` — email address assigned Super Admin access.
- `AI_GATEWAY_API_KEY` — server-side Vercel AI Gateway credential, if API-key authentication is used.
- `PAYSTACK_TEST_SECRET_KEY` — Paystack test-mode secret key.
- `PAYSTACK_LIVE_SECRET_KEY` — Paystack live-mode secret key.

Use the exact environment-variable names required by the current source code and deployment configuration. Keep all secret values private. Never add real credentials, database passwords, or API secret keys to this repository.

### Run locally

```bash
npm run dev
```

### Build for production

```bash
npm run build
```

Use the scripts defined in `package.json` as the source of truth for available commands.

## Deployment

The project is intended to be deployed on Vercel and connected to its GitHub repository.

1. Import the repository into Vercel.
2. Configure the required environment variables in the Vercel project.
3. Confirm the production branch and build settings.
4. Deploy the project.
5. Check the deployment logs and test the application and API routes.

The API routing is configured for Vercel's serverless deployment model. Keep the route structure within the limits of the selected Vercel plan.

## Security notes

- Do not commit `.env` files or secret credentials.
- Keep payment verification on the server.
- Configure Paystack test and live keys separately.
- Restrict administrative access to authorised accounts.
- Do not expose database service credentials in browser-side code.

## Contributing

Contributions, bug reports, and suggestions are welcome. Before submitting a change:

1. Describe the issue or improvement clearly.
2. Test the affected functionality.
3. Check that the production build completes.
4. Avoid committing secrets or real customer/farm data.

## Project

**M Nas Poultry**  
An M Nas Solutions project.

