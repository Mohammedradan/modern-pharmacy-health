import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createBranch } from '../src/platform/admin/branches-admin.js';
import { readDashboard } from '../src/platform/services/dashboard.js';
import { listBranchTreatmentRequests } from '../src/platform/treatment-requests/service.js';

const now = '2026-06-01T00:00:00.000Z';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-dashboard-attention-'));
  const dbPath = join(dir, 'dashboard-attention.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  return { db, ...boot };
}

function seedCustomer(db, id, userId) {
  db.prepare('INSERT INTO customers(id,display_name,created_by,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(id, 'عميل ' + id, userId, now, now);
}

function seedTreatment(db, { id, branchId, customerId, userId, status, medicineName = 'دواء' }) {
  const quoted = status === 'quoted';
  db.prepare(`INSERT INTO treatment_requests
    (id,branch_id,customer_id,request_type,status,medicine_name,quoted_total_minor,currency_code,created_by,created_at,updated_at)
    VALUES(?,?,?,'medicine_name',?,?,?,?,?,?,?)`)
    .run(id, branchId, customerId, status, medicineName,
      quoted ? 1000 : null, quoted ? 'YER' : null, userId, now, now);
}

test('pendingTreatmentRequests matches the bell summary (new + awaitingPatient) and stays distinct from prescriptions', t => {
  const { db, userId, branchId } = setup(t);
  seedCustomer(db, 'cust-a', userId);
  seedTreatment(db, { id: 'tr-new-1', branchId, customerId: 'cust-a', userId, status: 'submitted' });
  seedTreatment(db, { id: 'tr-new-2', branchId, customerId: 'cust-a', userId, status: 'submitted' });
  seedTreatment(db, { id: 'tr-quoted', branchId, customerId: 'cust-a', userId, status: 'quoted' });
  seedTreatment(db, { id: 'tr-under-review', branchId, customerId: 'cust-a', userId, status: 'under_review' });
  seedTreatment(db, { id: 'tr-needs-info', branchId, customerId: 'cust-a', userId, status: 'needs_info' });
  db.prepare(`INSERT INTO prescriptions
    (id,branch_id,customer_id,storage_key,mime_type,size_bytes,status,submitted_by,submitted_at)
    VALUES(?,?,?,?,?,?,?,?,?)`)
    .run('rx-1', branchId, 'cust-a', 'private/rx-1.png', 'image/png', 256, 'pending_review', userId, now);

  const dashboard = readDashboard(db, { userId, now });
  const bell = listBranchTreatmentRequests(db, { actorUserId: userId, branchId, limit: 1 }).summary;

  assert.equal(dashboard.pendingTreatmentRequests, bell.new + bell.awaitingPatient);
  assert.equal(dashboard.pendingTreatmentRequests, 3);
  assert.equal(dashboard.pendingPrescriptions, 1);
  assert.equal(dashboard.orders.underReview, 0);
});

test('pendingTreatmentRequests follows the active branch and requires treatment_requests.read', t => {
  const { db, userId, branchId } = setup(t);
  const second = createBranch(db, { actorUserId: userId, name: 'فرع ثانٍ', code: 'SEC', now });
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(second.id, userId, now, userId);
  seedCustomer(db, 'cust-b', userId);
  seedTreatment(db, { id: 'tr-local', branchId, customerId: 'cust-b', userId, status: 'submitted' });
  seedTreatment(db, { id: 'tr-other', branchId: second.id, customerId: 'cust-b', userId, status: 'quoted' });

  assert.equal(readDashboard(db, { userId, now }).pendingTreatmentRequests, 1);
  db.prepare('INSERT INTO user_branch_preferences(user_id,branch_id,updated_at) VALUES(?,?,?)').run(userId, second.id, now);
  assert.equal(readDashboard(db, { userId, now }).pendingTreatmentRequests, 1);

  // A pharmacist without treatment_requests.read still sees prescriptions only.
  db.prepare(`INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)`)
    .run('reader', 'صيدلي بلا صلاحية علاج', now, now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(branchId, 'reader', now, userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('reader-role', 'reader', 'role-pharmacist', branchId, now, userId);
  db.prepare(`DELETE FROM role_permissions WHERE role_id='role-pharmacist' AND permission_id='treatment-requests-read'`)
    .run();

  const limited = readDashboard(db, { userId: 'reader', now });
  assert.equal(limited.pendingTreatmentRequests, undefined);
  assert.equal(limited.pendingPrescriptions, 0);
});
