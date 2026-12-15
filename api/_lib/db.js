import pg from 'pg';
const { Pool } = pg;
let pool;
let schemaPromise;

export function db(){
  if(!process.env.POSTGRES_URL)throw new Error('POSTGRES_URL is not configured in Vercel.');
  if(!pool)pool=new Pool({connectionString:process.env.POSTGRES_URL,ssl:{rejectUnauthorized:false},max:2,idleTimeoutMillis:10000,connectionTimeoutMillis:10000});
  return pool;
}

export async function ensureSchema(){
  if(schemaPromise)return schemaPromise;
  schemaPromise=(async()=>{
  const p=db();
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_users(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await p.query("DO $mnas$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='poultry_users_role_check' AND pg_get_constraintdef(oid) LIKE '%super_admin%') THEN ALTER TABLE poultry_users DROP CONSTRAINT IF EXISTS poultry_users_role_check; ALTER TABLE poultry_users ADD CONSTRAINT poultry_users_role_check CHECK (role IN ('super_admin','admin','user')); END IF; END $mnas$;");
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_user_data(user_id UUID PRIMARY KEY REFERENCES poultry_users(id) ON DELETE CASCADE,data JSONB NOT NULL DEFAULT '{}'::jsonb,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_site_settings(setting_key TEXT PRIMARY KEY,setting_value JSONB NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);

  // Additive enterprise foundation. Existing user records are intentionally not migrated or modified here.
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_organisations(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','closed')),
    created_by UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_organisation_members(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES poultry_users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'owner' CHECK(role IN ('owner','admin','farm_manager','worker')),
    permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organisation_id,user_id)
  )`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS poultry_one_default_organisation_per_user
    ON poultry_organisation_members(user_id) WHERE is_default=TRUE`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_org_members_org_idx ON poultry_organisation_members(organisation_id)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_farms(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS poultry_one_default_farm_per_org
    ON poultry_farms(organisation_id) WHERE is_default=TRUE`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_farms_org_idx ON poultry_farms(organisation_id)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_inventory_plans(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    monthly_price_ngn NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK(monthly_price_ngn>=0),
    max_items INTEGER CHECK(max_items IS NULL OR max_items>=0),
    max_warehouses INTEGER CHECK(max_warehouses IS NULL OR max_warehouses>=0),
    is_custom BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_subscriptions(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    plan_id UUID NOT NULL REFERENCES poultry_inventory_plans(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','past_due','expired','cancelled','suspended')),
    billing_interval TEXT NOT NULL DEFAULT 'monthly' CHECK(billing_interval='monthly'),
    monthly_price_ngn NUMERIC(12,2) NOT NULL CHECK(monthly_price_ngn>=0),
    starts_at TIMESTAMPTZ,
    current_period_ends_at TIMESTAMPTZ,
    next_billing_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_subscriptions_org_status_idx
    ON poultry_subscriptions(organisation_id,status)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_custom_capacity_requests(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    requested_items INTEGER NOT NULL CHECK(requested_items>0),
    requested_warehouses INTEGER NOT NULL DEFAULT 1 CHECK(requested_warehouses>0),
    customer_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','under_review','quoted','approved','rejected','cancelled')),
    quoted_monthly_price_ngn NUMERIC(12,2) CHECK(quoted_monthly_price_ngn IS NULL OR quoted_monthly_price_ngn>=0),
    reviewed_by UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_capacity_requests_status_idx
    ON poultry_custom_capacity_requests(status,created_at DESC)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_payments(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    subscription_id UUID REFERENCES poultry_subscriptions(id) ON DELETE SET NULL,
    gateway TEXT NOT NULL DEFAULT 'paystack',
    payment_reference TEXT NOT NULL UNIQUE,
    amount_ngn NUMERIC(12,2) NOT NULL CHECK(amount_ngn>=0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','failed','refunded')),
    gateway_response JSONB NOT NULL DEFAULT '{}'::jsonb,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_payments_org_created_idx
    ON poultry_payments(organisation_id,created_at DESC)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_audit_logs(
    id BIGSERIAL PRIMARY KEY,
    organisation_id UUID REFERENCES poultry_organisations(id) ON DELETE SET NULL,
    actor_user_id UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL DEFAULT '',
    entity_id TEXT NOT NULL DEFAULT '',
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_audit_org_created_idx
    ON poultry_audit_logs(organisation_id,created_at DESC)`);

  const owner=String(process.env.SUPER_ADMIN_EMAIL||'').trim().toLowerCase();
  if(owner)await p.query("UPDATE poultry_users SET role='super_admin' WHERE lower(email)=$1",[owner]);
  })();
  try{await schemaPromise;}catch(error){schemaPromise=null;throw error;}
}
