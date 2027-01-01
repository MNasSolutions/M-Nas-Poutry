# Week 1 production-readiness review

**Review date:** 1 January 2027  
**Repository:** `MNasSolutions/M-Nas-Poutry`  
**Production data:** No database writes, resets, migrations, or payment operations were performed during this review.

## Confirmed changes

- Restored the missing `src/responsive.css` source file required by the existing import in `src/main.jsx`. The existing public copy is retained.
- Added server-side enforcement of the Super Admin's `allowRegistrations` setting. Direct requests to `POST /api/auth/register` can no longer bypass the UI's registration toggle. Registration is also blocked while maintenance mode is enabled.
- Added focused Node.js unit tests for the registration policy and PWA icon manifest, and included them in the GitHub Actions quality workflow.
- Updated the dynamic app icon endpoint to return a square SVG wrapper around the current uploaded logo. The manifest advertises 192x192 and 512x512 icon variants, and the icon URL is versioned from the logo/site-name setting update timestamp. Uploaded image data is embedded in the SVG, so the icon does not rely on external image loads.

## Security review

- Session cookies are configured as `HttpOnly`, `Secure`, and `SameSite=Lax`, with a 12-hour expiry.
- Session verification re-reads the user's current role and active status from PostgreSQL rather than trusting role claims in the JWT.
- User administration and subscription-plan mutation endpoints require the `super_admin` role. Organisation and farm data handlers check membership and write permissions.
- The registration toggle was previously enforced only in the React client; this review closes that direct-API bypass.
- Configure a dedicated, high-entropy `AUTH_SECRET` in Vercel. The current session helper falls back to `POSTGRES_URL` if `AUTH_SECRET` is absent; do not expose either value.

## Database backup and recovery

The repository contains PostgreSQL schema initialization and application data persistence, but no repository-owned automated database backup job or documented restore procedure was found. Actual Neon backup retention and point-in-time recovery settings are provider-side and could not be verified without access to the Neon project console.

Before treating data protection as production-verified:

1. Confirm that the active Neon plan has scheduled backups and point-in-time recovery enabled, and record the retention window.
2. Create a provider backup or branch before future schema changes.
3. Test a restore into an isolated Neon branch; validate representative row counts and relationships for users, user data, farms, farm data, subscriptions, and payments.
4. Record the recovery point objective (RPO), recovery time objective (RTO), and the person authorised to restore production.
5. Never test restoration by overwriting the live database.

The current schema initializer uses additive table/column/index creation and metadata backfill. It does drop and recreate selected check constraints, but no `DROP TABLE`, `TRUNCATE`, or `DELETE FROM` operation was found in the schema initializer. No schema initializer was run against production during this review.

## PWA and responsive verification

- The dynamic manifest and icon endpoint read the current site logo setting. Uploaded logos are embedded in a square SVG, and the manifest advertises 192x192 and 512x512 icon variants. The manifest icon URL changes when the logo or site name setting is updated.
- This satisfies the manifest's declared Chromium icon-size requirement at source level, but it does not prove the live icon renders correctly on every browser. Installed-icon refresh and install prompts still require Android Chrome and Samsung Internet device checks.
- The responsive stylesheet includes desktop, tablet, mobile, small-screen, landscape, and reduced-motion rules. A successful Vite build confirms bundling, but does not replace visual checks on real phones and tablets.

## Required manual checks

- Verify Neon backup retention/PITR and complete an isolated restore drill.
- Confirm the Vercel production project is accessible to the release operator and verify its latest production deployment.
- On Android Chrome and Samsung Internet, inspect the manifest, install prompt, installed icon, and icon refresh after changing the site logo.
- Smoke-test login, registration-disabled behaviour, farm navigation/back navigation, daily records, expenses, sales, subscription status, and payment history without initiating a payment.
- Check 320px mobile, 360px mobile, tablet portrait/landscape, and desktop widths for overflow and unreachable controls.
