import pg from 'pg';
const { Pool } = pg;
let pool;
let schemaPromise;

export function db(){
  if(!process.env.POSTGRES_URL)throw new Error('POSTGRES_URL is not configured in Vercel.');
  if(!pool)pool=new Pool({connectionString:process.env.POSTGRES_URL,ssl:{rejectUnauthorized:true},max:2,idleTimeoutMillis:10000,connectionTimeoutMillis:10000});
  return pool;
}

export async function ensureSchema(){
  if(schemaPromise)return schemaPromise;
  schemaPromise=(async()=>{
  const p=db();
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_users(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await p.query("ALTER TABLE poultry_users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE");
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_push_subscriptions(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES poultry_users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth_secret TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_push_subscriptions_user_idx ON poultry_push_subscriptions(user_id)`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_push_deliveries(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_key TEXT NOT NULL,
    user_id UUID NOT NULL REFERENCES poultry_users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(event_key,user_id,endpoint)
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_auth_rate_limits(bucket_key TEXT PRIMARY KEY,attempts INTEGER NOT NULL DEFAULT 0,window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),blocked_until TIMESTAMPTZ)`);
  await p.query("DO $mnas$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='poultry_users_role_check' AND pg_get_constraintdef(oid) LIKE '%super_admin%') THEN ALTER TABLE poultry_users DROP CONSTRAINT IF EXISTS poultry_users_role_check; ALTER TABLE poultry_users ADD CONSTRAINT poultry_users_role_check CHECK (role IN ('super_admin','admin','user')); END IF; END $mnas$;");
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_user_data(user_id UUID PRIMARY KEY REFERENCES poultry_users(id) ON DELETE CASCADE,data JSONB NOT NULL DEFAULT '{}'::jsonb,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_site_settings(setting_key TEXT PRIMARY KEY,setting_value JSONB NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  // Manual bank-transfer gateways are disabled; no receiving account details are seeded in application code.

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

  await p.query(`ALTER TABLE poultry_inventory_plans
    ADD COLUMN IF NOT EXISTS discount_price_ngn NUMERIC(12,2),
    ADD COLUMN IF NOT EXISTS discount_label TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS trial_days INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS features JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS duration_value INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS duration_unit TEXT NOT NULL DEFAULT 'months'`);
  await p.query(`UPDATE poultry_inventory_plans SET description=CASE
    WHEN code LIKE '%starter%' THEN 'For individual farmers and small farms. Manage essential farm records, daily production, expenses, sales and basic inventory in one organised workspace.'
    WHEN code LIKE '%growth%' THEN 'For expanding farms and growing businesses. Build on essential farm tools with expanded inventory, additional warehouses, stock movement tracking and richer performance reports.'
    WHEN code LIKE '%business%' THEN 'For large farms and professional farm organisations. Manage larger inventories, multiple farm locations, teams and advanced business operations from one central workspace.'
    ELSE description END WHERE description=''`);
  // Seed editable demo tiers once. Keep them inactive until the Super Admin explicitly publishes them.
  await p.query(`INSERT INTO poultry_inventory_plans(code,name,monthly_price_ngn,max_items,max_warehouses,is_custom,is_active,trial_days,features,sort_order)
    VALUES
      ('starter-1000','Starter',1000,50,1,FALSE,FALSE,0,'["Chicken records","Basic inventory","1 warehouse","Farm expense and sales tracking"]'::jsonb,10),
      ('growth-3000','Growth',3000,200,3,FALSE,FALSE,0,'["Everything in Starter","Expanded inventory","Up to 3 warehouses","Stock movement tracking","Farm performance reports"]'::jsonb,20),
      ('business-5000','Business',5000,500,10,FALSE,FALSE,0,'["Everything in Growth","Large inventory capacity","Up to 10 warehouses","Advanced inventory reports","Multi-farm organisation support"]'::jsonb,30)
    ON CONFLICT(code) DO NOTHING`);
  await p.query(`UPDATE poultry_inventory_plans SET description=CASE
    WHEN code LIKE '%starter%' THEN 'For individual farmers and small farms. Manage essential farm records, daily production, expenses, sales and basic inventory in one organised workspace.'
    WHEN code LIKE '%growth%' THEN 'For expanding farms and growing businesses. Build on essential farm tools with expanded inventory, additional warehouses, stock movement tracking and richer performance reports.'
    WHEN code LIKE '%business%' THEN 'For large farms and professional farm organisations. Manage larger inventories, multiple farm locations, teams and advanced business operations from one central workspace.'
    ELSE description END WHERE description=''`);

  // One-time correction of the old ₦10 placeholder plan. Publish the three
  // requested live tiers at their official prices without overwriting later
  // Super Admin price edits on subsequent application starts.
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_schema_migrations(
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const pricingMigration=await p.query(
    `INSERT INTO poultry_schema_migrations(name)
     VALUES('correct_poultry_live_plan_prices_v1')
     ON CONFLICT(name) DO NOTHING
     RETURNING name`
  );
  if(pricingMigration.rowCount){
    await p.query(`UPDATE poultry_inventory_plans SET monthly_price_ngn=1000,is_active=TRUE WHERE code='starter-1000'`);
    await p.query(`UPDATE poultry_inventory_plans SET monthly_price_ngn=3000,is_active=TRUE WHERE code='growth-3000'`);
    await p.query(`UPDATE poultry_inventory_plans SET monthly_price_ngn=5000,is_active=TRUE WHERE code='business-5000'`);
    await p.query(`UPDATE poultry_inventory_plans SET is_active=FALSE WHERE lower(name)='m nas' AND monthly_price_ngn=10`);
  }

  const featureMigration=await p.query(
    `INSERT INTO poultry_schema_migrations(name)
     VALUES('expand_poultry_plan_feature_lists_v1')
     ON CONFLICT(name) DO NOTHING
     RETURNING name`
  );
  if(featureMigration.rowCount){
    await p.query(`UPDATE poultry_inventory_plans SET features=
      '["Chicken batch registration (broilers, layers and other flock types)","Daily records: feed, mortality, weight and medication","Feed catalogue and supplier price tracking","Farm expenses and sales records","Profit, loss and flock performance analysis","M Nas Poultry AI Assistant","Farm profile and private account workspace","Offline record entry with cloud sync when online","Data backup and export","Up to 50 inventory items","1 warehouse","Basic stock records"]'::jsonb
      WHERE code='starter-1000'`);
    await p.query(`UPDATE poultry_inventory_plans SET features=
      '["Everything in Starter","Up to 200 inventory items","Up to 3 warehouses","Receive, issue and adjust stock","Stock movement history and tracking","Expanded inventory management","Farm performance and inventory reports","Supplier and stock reference notes","M Nas Poultry AI Assistant","Offline record entry with cloud sync when online"]'::jsonb
      WHERE code='growth-3000'`);
    await p.query(`UPDATE poultry_inventory_plans SET features=
      '["Everything in Growth","Up to 500 inventory items","Up to 10 warehouses","Advanced inventory reports","Multi-farm organisation workspace","Organisation member and role management","Cross-farm business oversight","Detailed flock, sales and expense analysis","Stock movement and inventory monitoring","M Nas Poultry AI Assistant","Offline record entry with cloud sync when online"]'::jsonb
      WHERE code='business-5000'`);
  }

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_subscriptions(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    plan_id UUID NOT NULL REFERENCES poultry_inventory_plans(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','past_due','expired','cancelled','suspended')),
    billing_interval TEXT NOT NULL DEFAULT 'monthly',
    monthly_price_ngn NUMERIC(12,2) NOT NULL CHECK(monthly_price_ngn>=0),
    starts_at TIMESTAMPTZ,
    current_period_ends_at TIMESTAMPTZ,
    next_billing_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  // Store each subscription's exact duration; existing rows default to one unit.
  await p.query(`ALTER TABLE poultry_subscriptions ADD COLUMN IF NOT EXISTS billing_duration_value INTEGER NOT NULL DEFAULT 1`);
  await p.query(`ALTER TABLE poultry_subscriptions DROP CONSTRAINT IF EXISTS poultry_subscriptions_billing_interval_check`);
  await p.query(`ALTER TABLE poultry_subscriptions ADD CONSTRAINT poultry_subscriptions_billing_interval_check CHECK(billing_interval IN ('minutes','hours','days','weekly','weeks','monthly','months','yearly','years'))`);
  await p.query(`UPDATE poultry_subscriptions SET billing_interval=CASE billing_interval WHEN 'weekly' THEN 'weeks' WHEN 'monthly' THEN 'months' WHEN 'yearly' THEN 'years' ELSE billing_interval END`);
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

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_subscription_notifications(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id UUID NOT NULL UNIQUE REFERENCES poultry_payments(id) ON DELETE CASCADE,
    customer_email TEXT NOT NULL DEFAULT '',
    organisation_name TEXT NOT NULL DEFAULT '',
    plan_name TEXT NOT NULL DEFAULT '',
    amount_ngn NUMERIC(12,2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at TIMESTAMPTZ
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_subscription_notifications_created_idx
    ON poultry_subscription_notifications(created_at DESC)`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_admin_activity_notifications(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_key TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    organisation_id UUID REFERENCES poultry_organisations(id) ON DELETE SET NULL,
    farm_id UUID REFERENCES poultry_farms(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at TIMESTAMPTZ
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_admin_activity_notifications_created_idx
    ON poultry_admin_activity_notifications(created_at DESC)`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_customer_subscription_notifications(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    subscription_id UUID NOT NULL REFERENCES poultry_subscriptions(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK(type IN ('expiring','expired')),
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at TIMESTAMPTZ,
    UNIQUE(subscription_id,type)
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_customer_subscription_notifications_org_idx
    ON poultry_customer_subscription_notifications(organisation_id,created_at DESC)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_farm_data(
    farm_id UUID PRIMARY KEY REFERENCES poultry_farms(id) ON DELETE CASCADE,
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_farm_data_org_idx ON poultry_farm_data(organisation_id)`);

  await p.query(`CREATE TABLE IF NOT EXISTS poultry_warehouses(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    farm_id UUID REFERENCES poultry_farms(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    created_by UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(organisation_id,name)
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_warehouses_org_idx ON poultry_warehouses(organisation_id)`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_inventory_items(
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    warehouse_id UUID NOT NULL REFERENCES poultry_warehouses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Other',
    unit TEXT NOT NULL DEFAULT 'pcs',
    quantity NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK(quantity>=0),
    reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK(reorder_level>=0),
    unit_cost_ngn NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(unit_cost_ngn>=0),
    supplier TEXT NOT NULL DEFAULT '',
    expiry_date DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_inventory_org_warehouse_idx ON poultry_inventory_items(organisation_id,warehouse_id)`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_stock_movements(
    id BIGSERIAL PRIMARY KEY,
    organisation_id UUID NOT NULL REFERENCES poultry_organisations(id) ON DELETE CASCADE,
    warehouse_id UUID NOT NULL REFERENCES poultry_warehouses(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES poultry_inventory_items(id) ON DELETE CASCADE,
    movement_type TEXT NOT NULL CHECK(movement_type IN ('receive','issue','adjust')),
    quantity NUMERIC(14,3) NOT NULL CHECK(quantity>0),
    reference TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    actor_user_id UUID REFERENCES poultry_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE INDEX IF NOT EXISTS poultry_stock_movements_item_idx ON poultry_stock_movements(item_id,created_at DESC)`);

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

  // Super Admin privileges are assigned only through an already-authorized account workflow.

  // Idempotent metadata backfill: one initial organisation and default farm per existing account.
  // The legacy poultry_user_data JSONB payload is read only and remains untouched.
  await p.query(`INSERT INTO poultry_organisations(name,slug,created_by)
    SELECT COALESCE(NULLIF(d.data->'profile'->>'farm',''), split_part(u.email,'@',1) || ' Poultry'),
           'org-' || replace(u.id::text,'-',''), u.id
    FROM poultry_users u
    LEFT JOIN poultry_user_data d ON d.user_id=u.id
    WHERE NOT EXISTS (SELECT 1 FROM poultry_organisation_members m WHERE m.user_id=u.id)
    ON CONFLICT(slug) DO NOTHING`);
  await p.query(`INSERT INTO poultry_organisation_members(organisation_id,user_id,role,is_default)
    SELECT o.id,u.id,'owner',TRUE
    FROM poultry_users u
    JOIN poultry_organisations o ON o.slug='org-' || replace(u.id::text,'-','')
    ON CONFLICT(organisation_id,user_id) DO NOTHING`);
  await p.query(`INSERT INTO poultry_farms(organisation_id,name,location,phone,is_default,created_by)
    SELECT o.id,
      COALESCE(NULLIF(d.data->'profile'->>'farm',''),'My Poultry Farm'),
      COALESCE(d.data->'profile'->>'location',''),
      COALESCE(d.data->'profile'->>'phone',''),
      TRUE,u.id
    FROM poultry_users u
    JOIN poultry_organisation_members m ON m.user_id=u.id AND m.is_default=TRUE
    JOIN poultry_organisations o ON o.id=m.organisation_id
    LEFT JOIN poultry_user_data d ON d.user_id=u.id
    WHERE NOT EXISTS (SELECT 1 FROM poultry_farms f WHERE f.organisation_id=o.id AND f.is_default=TRUE)`);
  })();
  try{await schemaPromise;}catch(error){schemaPromise=null;throw error;}
}


export async function ensureUserOrganisation(client,userId){
  const userResult=await client.query('SELECT id,email FROM poultry_users WHERE id=$1',[userId]);
  if(!userResult.rowCount)throw new Error('New account was not found while creating its organisation.');
  const user=userResult.rows[0];
  const dataResult=await client.query('SELECT data FROM poultry_user_data WHERE user_id=$1',[userId]);
  const profile=dataResult.rows[0]?.data?.profile||{};
  const farmName=String(profile.farm||'My Poultry Farm').slice(0,120);
  const location=String(profile.location||'').slice(0,180);
  const phone=String(profile.phone||'').slice(0,40);
  const orgName=farmName||String(user.email).split('@')[0]+' Poultry';
  const slug='org-'+String(user.id).replace(/-/g,'');
  const org=await client.query(
    `INSERT INTO poultry_organisations(name,slug,created_by)
     VALUES($1,$2,$3)
     ON CONFLICT(slug) DO UPDATE SET name=EXCLUDED.name
     RETURNING id`,
    [orgName,slug,user.id]
  );
  await client.query(
    `INSERT INTO poultry_organisation_members(organisation_id,user_id,role,is_default)
     VALUES($1,$2,'owner',TRUE)
     ON CONFLICT(organisation_id,user_id) DO NOTHING`,
    [org.rows[0].id,user.id]
  );
  await client.query(
    `INSERT INTO poultry_farms(organisation_id,name,location,phone,is_default,created_by)
     VALUES($1,$2,$3,$4,TRUE,$5)
     ON CONFLICT DO NOTHING`,
    [org.rows[0].id,farmName,location,phone,user.id]
  );
  return org.rows[0].id;
}
