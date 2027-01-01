CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  email text NOT NULL,
  name text NOT NULL,
  password_hash text,
  role text NOT NULL CHECK (role IN ('admin','finance','contributor','viewer')),
  active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT false,
  last_login timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email));

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS password_tokens (
  token_hash text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
  id serial PRIMARY KEY,
  name text NOT NULL,
  vendor text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  account_ref text NOT NULL DEFAULT '',
  owner text NOT NULL DEFAULT '',
  currency char(3) NOT NULL DEFAULT 'USD',
  monthly_budget numeric(14,2),
  renewal_date date,
  keywords text[] NOT NULL DEFAULT '{}',
  notes text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS services_name_key ON services (lower(name));

CREATE TABLE IF NOT EXISTS invoices (
  id serial PRIMARY KEY,
  service_id int REFERENCES services ON DELETE RESTRICT,
  filename text NOT NULL,
  mime text NOT NULL,
  file bytea NOT NULL,
  sha256 text NOT NULL UNIQUE,
  invoice_number text,
  invoice_date date,
  due_date date,
  period_start date,
  period_end date,
  month date,               -- month the cost is reported under
  currency char(3),
  subtotal numeric(14,2),
  tax numeric(14,2),
  total numeric(14,2),
  net numeric(14,2),        -- before tax; compared with recorded usage
  extraction jsonb NOT NULL DEFAULT '{}',
  verification jsonb NOT NULL DEFAULT '{}',
  check_status text NOT NULL DEFAULT 'unverified' CHECK (check_status IN ('verified','discrepancy','unverified')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  review_note text NOT NULL DEFAULT '',
  reviewed_by int REFERENCES users ON DELETE SET NULL,
  reviewed_at timestamptz,
  paid_on date,
  uploaded_by int REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoices_service_month ON invoices (service_id, month);

-- Goes up with every edit, so an approval applies only to what the approver saw.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS revision int NOT NULL DEFAULT 0;

-- Set when a person verifies an invoice that the checks could not, or found a discrepancy in.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS verified_by int REFERENCES users ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS verified_note text NOT NULL DEFAULT '';
ALTER TABLE services ADD COLUMN IF NOT EXISTS country char(2);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id serial PRIMARY KEY,
  invoice_id int NOT NULL REFERENCES invoices ON DELETE CASCADE,
  position int NOT NULL,
  description text NOT NULL,
  quantity numeric(20,6),
  unit text NOT NULL DEFAULT '',
  unit_price numeric(20,8),
  amount numeric(14,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS invoice_lines_invoice ON invoice_lines (invoice_id);

CREATE TABLE IF NOT EXISTS usage_records (
  id serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services ON DELETE RESTRICT,
  month date NOT NULL,
  item text NOT NULL,
  quantity numeric(20,6),
  unit text NOT NULL DEFAULT '',
  amount numeric(16,4),
  currency char(3) NOT NULL,
  source text NOT NULL CHECK (source IN ('manual','import','invoice')),
  invoice_id int REFERENCES invoices ON DELETE CASCADE,
  created_by int REFERENCES users ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS usage_key ON usage_records (service_id, month, lower(item), lower(unit), currency);

CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS assets (key text PRIMARY KEY, mime text NOT NULL, data bytea NOT NULL);
CREATE TABLE IF NOT EXISTS notices (key text PRIMARY KEY, sent_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  user_id int REFERENCES users ON DELETE SET NULL,
  actor text NOT NULL,
  action text NOT NULL,
  target text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT ''
);
