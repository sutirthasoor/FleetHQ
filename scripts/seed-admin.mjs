// Usage: node --env-file=.env.local scripts/seed-admin.mjs
// Optional env: ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_FIRST, ADMIN_LAST, COMPANY_NAME
import fs from "fs";
import pg from "pg";
import bcrypt from "bcryptjs";

const url = process.env.LOCAL_DATABASE_URL;
if (!url) { console.error("LOCAL_DATABASE_URL missing"); process.exit(1); }
const email = (process.env.ADMIN_EMAIL || "admin@fleethq.local").toLowerCase();
const password = process.env.ADMIN_PASSWORD || "Welcome@123";
const company = process.env.COMPANY_NAME || "FleetHQ Demo Co";

const pool = new pg.Pool({ connectionString: url, ssl: /supabase|neon\.tech/.test(url) ? { rejectUnauthorized: false } : false });
const q = (t, p) => pool.query(t, p);

// 1. permissions, parsed from lib/rbac/seed.ts (same list the app uses)
const src = fs.readFileSync("lib/rbac/seed.ts", "utf8");
const re = /\{\s*name:\s*"([^"]+)",\s*description:\s*"([^"]*)",\s*scope:\s*"(company|system)"/g;
const companyNames = new Set();
for (const [, name, description, scope] of src.matchAll(re)) {
  if (scope === "company") companyNames.add(name);
  await q(
    `INSERT INTO permissions (name, description, scope) VALUES ($1,$2,$3)
     ON CONFLICT (name) DO UPDATE SET description=EXCLUDED.description, scope=EXCLUDED.scope`,
    [name, description, scope]);
}
console.log(`permissions ok (${companyNames.size} company-level)`);

// 2. company
let c = (await q(`SELECT id FROM admin_companies WHERE name=$1 AND deleted_at IS NULL`, [company])).rows[0];
if (!c) c = (await q(
  `INSERT INTO admin_companies (name, status, contact_person, contact_email, contact_phone, country)
   VALUES ($1,'active',$2,$3,'0000000000','India') RETURNING id`,
  [company, "Admin", email])).rows[0];

// 3. admin role with all company permissions
let r = (await q(`SELECT id FROM roles WHERE company_id=$1 AND name='Admin'`, [c.id])).rows[0];
if (!r) r = (await q(`INSERT INTO roles (company_id, name, description) VALUES ($1,'Admin','Full company access') RETURNING id`, [c.id])).rows[0];
await q(
  `INSERT INTO role_permissions (role_id, permission_id)
   SELECT $1, id FROM permissions WHERE name = ANY($2) ON CONFLICT DO NOTHING`,
  [r.id, [...companyNames]]);

// 4. user
const hash = bcrypt.hashSync(password, 10);
const u = (await q(
  `INSERT INTO users (company_id, first_name, last_name, email, password_hash, status)
   VALUES ($1,$2,$3,$4,$5,'active')
   ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, company_id=EXCLUDED.company_id, status='active'
   RETURNING id`,
  [c.id, process.env.ADMIN_FIRST || "Admin", process.env.ADMIN_LAST || "User", email, hash])).rows[0];
await q(`INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [u.id, r.id]);

console.log(`\nDone. Login: ${email} / ${password}`);
await pool.end();