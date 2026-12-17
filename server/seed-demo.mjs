// Explicit, local-only fixture. Never imported by a server or migration.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from './src/platform/data/migrations.js';
import { bootstrapWithConnection } from './src/platform/runtime/bootstrap.js';
import { appendAuditEvent } from './src/platform/services/audit.js';
import { hashPassword, loginIdentifier } from './src/platform/auth/authentication.js';
import { addBranchMember } from './src/platform/identity/branch-memberships.js';
import { assignBranchRole } from './src/platform/identity/roles.js';
import { createManagedCustomer } from './src/platform/customers/accounts.js';
import { createCatalogCategory, createCatalogProduct, setBranchProductPrice } from './src/platform/catalog/service.js';
import { createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt } from './src/platform/inventory/service.js';
import { createSupplier, postSupplierInvoice } from './src/platform/finance/purchasing-service.js';
import { setStorefrontSettings, setStorefrontProductVisibility } from './src/platform/storefront/service.js';
import {
  createCustomerAddress, createStorefrontOrder, reviewOrder, acceptOrder, prepareFulfillment,
  readyFulfillment, assignCourier, dispatchFulfillment, recordCourierOutcome
} from './src/platform/orders/service.js';
import { convertOrderToSale } from './src/platform/sales/service.js';
import { createPaymentMethod, issueInvoiceForSale } from './src/platform/finance/service.js';
import { createPrescriptionRecord } from './src/platform/prescriptions/service.js';
import { createCustomerSupportTicket } from './src/platform/support/service.js';
import { validatePrescriptionImageBytes } from './prescription-image.mjs';
import { addComprehensiveScenarios, addTodayCashSale } from './demo-scenarios.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const categories = [
  'مسكنات وخافضات حرارة', 'مضادات حيوية', 'فيتامينات ومكملات', 'أدوية الأمراض المزمنة',
  'العناية بالبشرة والشعر', 'مستلزمات طبية', 'أمومة وطفولة'
];
// Category, Arabic and English name, selling price (YER), packs, expiry in days, prescription, base unit.
const items = [
  [0, 'باراسيتامول 500 ملغ', 'Paracetamol 500 mg', 650, 54, 380],
  [2, 'فيتامين د 1000 وحدة', 'Vitamin D3 1000 IU', 2800, 31, 490, false, 'bottle'],
  [1, 'أموكسيسيلين 500 ملغ', 'Amoxicillin 500 mg', 1800, 45, 270, true],
  [4, 'كريم مرطب للبشرة', 'Moisturizing Cream', 2400, 26, 220],
  [5, 'مقياس حرارة رقمي', 'Digital Thermometer', 3600, 4, 900],
  [0, 'إيبوبروفين 200 ملغ', 'Ibuprofen 200 mg', 900, 37, 42],
  [2, 'فيتامين سي فوار', 'Vitamin C Effervescent', 1500, 48, 312, false, 'bottle'],
  [1, 'أزيثروميسين 250 ملغ', 'Azithromycin 250 mg', 2250, 18, 395, true],
  [6, 'كريم عناية للأطفال', 'Baby Barrier Cream', 1700, 32, 280],
  [3, 'ميتفورمين 500 ملغ', 'Metformin 500 mg', 1300, 61, 520, true],
  [5, 'شاش طبي معقم', 'Sterile Gauze Pads', 550, 94, 720],
  [4, 'واقي شمس بعامل حماية 50', 'Sunscreen SPF 50', 5400, 22, 190],
  [0, 'شراب باراسيتامول للأطفال', 'Paracetamol Suspension', 1200, 28, 230, false, 'bottle'],
  [2, 'أوميغا 3', 'Omega-3 Fish Oil', 4900, 29, 340, false, 'bottle'],
  [3, 'أملوديبين 5 ملغ', 'Amlodipine 5 mg', 2100, 38, 480, true],
  [5, 'لاصقات جروح متنوعة', 'Assorted Plasters', 800, 76, 730],
  [6, 'مناديل أطفال حساسة', 'Sensitive Baby Wipes', 1100, 7, 365],
  [4, 'شامبو للعناية بالشعر', 'Gentle Care Shampoo', 3200, 16, 290, false, 'bottle'],
  [3, 'أتورفاستاتين 20 ملغ', 'Atorvastatin 20 mg', 3500, 24, 520, true],
  [2, 'مكمل الزنك 15 ملغ', 'Zinc 15 mg', 1900, 23, 24, false, 'bottle']
];
const people = [
  ['owner', 'المالك', 'مدير الصيدلية', '+967770900001'],
  ['pharmacist', 'الصيدلي', 'صيدلي تجريبي', '+967770900002'],
  ['courier', 'المندوب', 'مندوب تجريبي', '+967770900003'],
  ['customer', 'العميل', 'عميل تجريبي', '+967770900004']
];
const offset = (now, minutes) => new Date(Date.parse(now) + minutes * 60000).toISOString();
const address = 'عنوان افتراضي للتجربة، المنطقة 1';
const command = context => ({ ...context, requestId: randomUUID(), idempotencyKey: randomUUID() });

// The business services own short synchronous transactions. Enclose each one
// in a SQLite savepoint on this connection so no partial seed can commit.
function seedConnection(db) {
  const statements = new Map([
    ['BEGIN IMMEDIATE', 'SAVEPOINT demo_command'],
    ['COMMIT', 'RELEASE demo_command'],
    ['ROLLBACK', 'ROLLBACK TO demo_command; RELEASE demo_command']
  ]);
  return {
    prepare: sql => db.prepare(sql),
    exec(sql) {
      if (!statements.has(sql)) throw new Error('Unsupported demo transaction.');
      db.exec(statements.get(sql));
    }
  };
}

function inspect(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  if (tables.size && !tables.has('schema_migrations')) throw new Error('ليست قاعدة بيانات المنصة.');
  if (tables.has('audit_logs') && db.prepare("SELECT 1 FROM audit_logs WHERE action='demo.seed.completed'").get()) {
    return 'complete';
  }
  // A blank database or an owner-only bootstrap is safe. Do not mix demo
  // ledgers, account access, publication or stock with an operating pharmacy.
  for (const table of ['customers', 'products', 'categories', 'suppliers', 'stock_locations', 'orders',
    'journal_entries', 'sales', 'branch_storefront_settings', 'branch_storefront_products',
    'payment_methods', 'goods_receipts', 'supplier_invoices', 'supplier_payments', 'supplier_returns',
    'inventory_balances', 'stock_movements', 'stock_reservations', 'cashboxes', 'cash_shifts',
    'invoices', 'payments', 'prescriptions', 'support_tickets', 'customer_addresses', 'app_settings']) {
    if (tables.has(table) && db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) {
      throw new Error('توجد بيانات تشغيلية. حدّد قاعدة عرض فارغة عبر PHARMACY_V1_DB.');
    }
  }
  if (tables.has('audit_logs') && db.prepare("SELECT 1 FROM audit_logs WHERE action<>'platform.bootstrap' LIMIT 1").get()) {
    throw new Error('توجد سجلات تدقيق سابقة. استخدم قاعدة عرض فارغة ومعزولة.');
  }
  if (!tables.has('users') || !db.prepare('SELECT 1 FROM users').get()) return null;
  const owner = db.prepare(`SELECT u.id AS userId, b.id AS branchId FROM users u
    JOIN user_roles ur ON ur.user_id=u.id AND ur.branch_id IS NULL
    JOIN roles r ON r.id=ur.role_id AND r.code='owner' AND r.is_active=1
    JOIN branch_users bu ON bu.user_id=u.id AND bu.is_active=1
    JOIN branches b ON b.id=bu.branch_id AND b.is_default=1 AND b.is_active=1
    WHERE u.is_active=1 AND (SELECT count(*) FROM users)=1`).get();
  if (!owner) throw new Error('توجد حسابات مسبقة. استخدم قاعدة عرض فارغة.');
  return owner;
}

function addStaff(db, context, person) {
  const userId = randomUUID();
  db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(userId, person.name, person.phone, context.now, context.now);
  addBranchMember(db, { ...command(context), targetUserId: userId });
  assignBranchRole(db, { ...command(context), targetUserId: userId, roleCode: person.role });
  return userId;
}

function stockPharmacy(db, context) {
  const { now } = context;
  const groups = categories.map((name, i) => createCatalogCategory(db, {
    ...command(context), code: `DEMO-C${i + 1}`, name
  }));
  const location = createStockLocation(db, { ...command(context), code: 'DEMO-01', name: 'مخزن الصيدلية' });
  const products = [];
  setStorefrontSettings(db, { ...context, isEnabled: true });
  for (const [index, name] of ['شركة الرعد للأدوية - تجريبي', 'مورد تجريبي 2'].entries()) {
    const n = index + 1;
    const supplier = createSupplier(db, { ...command(context), code: `DEMO-S${n}`, name, address: 'عنوان افتراضي' });
    const receipt = createGoodsReceipt(db, { ...command(context), receiptNumber: `DEMO-GR-${n}`,
      sourceType: 'supplier', sourceReference: `DEMO-INV-${n}`, receivedAt: now });
    for (const [i, item] of items.entries()) {
      const [category, name, genericName, price, quantity, days, requiresPrescription = false, unit = 'box'] = item;
      if (Number(category >= 4) !== index) continue;
      const number = String(i + 1).padStart(3, '0');
      const product = createCatalogProduct(db, { ...command(context), sku: `MP-${number}`, name, genericName,
        categoryId: groups[category].id, baseUnitId: `unit-${unit}`, isSplittable: false, requiresPrescription });
      const ids = { productId: product.id, productUnitId: product.baseProductUnitId };
      setBranchProductPrice(db, { ...command(context), ...ids, currencyCode: 'YER', amountMinor: price * 100, effectiveAt: now });
      addGoodsReceiptLine(db, { ...command(context), ...ids, receiptId: receipt.id, quantityNumerator: quantity,
        batchNumber: `LOT-${number}`, expiryDate: offset(now, days * 1440).slice(0, 10),
        locationId: location.id, unitCostScaled: String(price * 700000) });
      setStorefrontProductVisibility(db, { ...context, productId: product.id, isVisible: true });
      products[i] = { ...ids, quantityNumerator: '1', quantityDenominator: '1' };
    }
    postGoodsReceipt(db, { ...command(context), receiptId: receipt.id });
    postSupplierInvoice(db, { ...command(context), goodsReceiptId: receipt.id, supplierId: supplier.id,
      invoiceNumber: `DEMO-INV-${n}`, invoiceDate: now.slice(0, 10), currencyCode: 'YER' });
  }
  return products;
}

function placeOrders(db, context, products, customer, courierUserId, now, bankMethod = null) {
  const bank = bankMethod ?? createPaymentMethod(db, { ...command(context), code: 'DEMO-BANK', name: 'تحويل بنكي', methodType: 'bank_transfer' });
  createCustomerAddress(db, { ...command(context), customerId: customer.customerId, isDefault: true,
    contactName: customer.name, contactPhone: customer.phone, label: 'المنزل', addressText: address, city: 'صنعاء' });
  const orders = {};
  for (const [status, minutes, lines] of [
    ['delivered', -180, [0, 1]], ['dispatched', -70, [3, 10]], ['accepted', -25, [6]], ['under_review', -8, [2]]
  ]) {
    const pickup = status === 'accepted';
    const order = createStorefrontOrder(db, { ...command(context), actorUserId: customer.userId,
      deliveryMethod: pickup ? 'pickup' : 'delivery', deliveryAddress: pickup ? null : address,
      lines: lines.map(i => products[i]), now: offset(now, minutes) });
    orders[status] = order.id;
    const step = delta => ({ ...command(context), orderId: order.id, now: offset(now, minutes + delta) });
    reviewOrder(db, step(2));
    if (status === 'under_review') continue;
    const { fulfillmentId } = acceptOrder(db, { ...step(4), reservationTtlMs: 86400000 });
    if (status === 'accepted') continue;
    prepareFulfillment(db, { ...step(6), fulfillmentId });
    readyFulfillment(db, { ...step(10), fulfillmentId });
    const sale = convertOrderToSale(db, step(11));
    issueInvoiceForSale(db, { ...step(12), saleId: sale.id, payments: [{ paymentMethodId: bank.id, amountMinor: sale.totalMinor }] });
    assignCourier(db, { ...step(13), fulfillmentId, courierUserId });
    dispatchFulfillment(db, { ...step(15), fulfillmentId });
    if (status === 'delivered') {
      recordCourierOutcome(db, { ...step(49), actorUserId: courierUserId, fulfillmentId, outcome: 'delivered' });
    }
  }
  createCustomerSupportTicket(db, { ...command(context), now, userId: customer.userId,
    orderId: orders.dispatched, category: 'delivery', subject: 'موعد وصول الطلب',
    message: 'مرحباً، هل يمكن للمندوب الاتصال بي قبل الوصول؟' });
  return orders.under_review;
}

function prescriptionFile(storageDir, key) {
  const publicRoot = realpathSync(join(here, 'public'));
  const dir = join(storageDir, 'prescriptions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const root = realpathSync(storageDir), actual = realpathSync(dir);
  if (root === publicRoot || root.startsWith(publicRoot + sep) || actual !== join(root, 'prescriptions')) {
    throw new Error('اختر مجلد وصفات خاصاً خارج المجلد العام.');
  }
  return join(actual, key + '.bin');
}

async function seedDemo() {
  const comprehensive = process.argv.includes('--comprehensive');
  const demoPassword = process.env.PHARMACY_DEMO_PASSWORD;
  if (comprehensive && (typeof demoPassword !== 'string' || demoPassword.length < 12 || demoPassword.length > 1024)) {
    throw new Error('حدّد PHARMACY_DEMO_PASSWORD بقيمة خاصة بالتجربة من 12 حرفاً على الأقل.');
  }
  if (process.env.NODE_ENV === 'production') throw new Error('البيانات التجريبية غير متاحة في بيئة الإنتاج.');
  if (!process.env.PHARMACY_V1_DB?.trim() || !process.env.PHARMACY_PRIVATE_FILES_DIR?.trim()) {
    throw new Error('حدّد مساري قاعدة العرض وملفاتها الخاصة صراحةً؛ لا تستخدم المسارات الافتراضية.');
  }
  const dbPath = resolve(process.env.PHARMACY_V1_DB);
  const storageDir = resolve(process.env.PHARMACY_PRIVATE_FILES_DIR);
  if (existsSync(dbPath)) {
    const existing = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const state = inspect(existing);
      if (state === 'complete') {
        if (comprehensive && !existing.prepare("SELECT 1 FROM audit_logs WHERE action='demo.comprehensive.completed'").get())
          throw new Error('قاعدة العرض القديمة غير مؤهلة؛ استخدم قاعدة عرض جديدة.');
        return [];
      }
      if (comprehensive) throw new Error('استخدم ملف قاعدة عرض جديداً غير موجود مسبقاً.');
    } finally { existing.close(); }
  }
  if (comprehensive) {
    if (existsSync(storageDir))
      throw new Error('استخدم مسار مجلد ملفات خاص جديد غير موجود مسبقاً.');
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    // Atomically claim a new database path: never migrate an existing database.
    closeSync(openSync(dbPath, 'wx', 0o600));
  }
  migrateDatabase({ dbPath });
  const accounts = [];
  const identities = comprehensive ? [...people,
    ['cashier', 'الكاشير', 'كاشير تجريبي', '+967770900005'],
    ['customer', 'العميل 2', 'عميل تجريبي 2', '+967770900006'],
    ['customer', 'العميل 3', 'عميل تجريبي 3', '+967770900007']] : people;
  for (const [role, label, name, phone] of identities) {
    const password = comprehensive ? demoPassword : randomBytes(18).toString('base64url');
    accounts.push({ role, label, name, phone, password, passwordHash: await hashPassword(password) });
  }
  const now = new Date().toISOString(), start = offset(now, comprehensive ? -9 * 1440 : -360);
  const connection = new DatabaseSync(dbPath);
  let createdFile;
  const cleanup = [];
  try {
    connection.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const db = seedConnection(connection);
    const existing = inspect(db);
    if (existing === 'complete') return [];
    const [owner, pharmacist, courier, customer] = accounts;
    const { branchId, userId: actorUserId } = existing ?? bootstrapWithConnection(db, {
      ownerPhone: owner.phone, ownerName: owner.name, branchName: comprehensive ? 'الفرع الرئيسي' : 'الفرع الرئيسي - صنعاء', now: start
    });
    const context = { branchId, actorUserId, now: start };
    const staff = [pharmacist, courier, ...accounts.slice(4).filter(person => person.role !== 'customer')];
    if (existing) {
      const phone = db.prepare('SELECT phone FROM users WHERE id=?').get(actorUserId).phone;
      if (phone && accounts.slice(1).some(a => a.phone === loginIdentifier(phone))) throw new Error('رقم مستخدم مسبقاً.');
    } else staff.unshift(owner);
    for (const person of staff) {
      person.userId = person === owner ? actorUserId : addStaff(db, context, person);
      db.prepare("INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at) VALUES(?,?,'scrypt',?)")
        .run(person.userId, person.passwordHash, start);
    }
    db.prepare('INSERT OR IGNORE INTO app_settings(key,value_json,updated_at,updated_by) VALUES(?,?,?,?)')
      .run('pharmacy', JSON.stringify({ name: 'الصيدلية الحديثة', city: 'صنعاء', currencyCode: 'YER' }), start, actorUserId);
    // Store settings consumed by the admin settings console and storefront checkout.
    db.prepare('INSERT OR IGNORE INTO app_settings(key,value_json,updated_at,updated_by) VALUES(?,?,?,?)')
      .run('store.settings', JSON.stringify({
        pharmacyName: 'الصيدلية الحديثة',
        contactPhone: '+967770900000',
        addressText: 'عنوان افتراضي للتجربة',
        workingHours: 'السبت – الخميس: 8 ص – 10 م',
        currencyCode: 'YER'
      }), start, actorUserId);
    const profile = createManagedCustomer(db, { ...context, displayName: customer.name, phone: customer.phone,
      verificationNote: 'حساب عرض تجريبي فقط', passwordHash: customer.passwordHash });
    const extraCustomers = accounts.slice(4).filter(person => person.role === 'customer').map(person => ({ ...person,
      ...createManagedCustomer(db, { ...context, displayName: person.name, phone: person.phone,
        verificationNote: 'حساب عرض تجريبي فقط', passwordHash: person.passwordHash }) }));
    const products = stockPharmacy(db, context);
    let extraAccounts = [];
    const bank = comprehensive ? createPaymentMethod(db, { ...command(context), code: 'DEMO-BANK',
      name: 'تحويل بنكي', methodType: 'bank_transfer' }) : null;
    if (comprehensive) {
      extraAccounts = await addComprehensiveScenarios(db, { context, now, products, customer: { ...customer, ...profile },
        extraCustomers, pharmacist, cashier: accounts.find(a => a.role === 'cashier'), courier, demoPassword, storageDir, cleanup });
      appendAuditEvent(db, { actorUserId, branchId, action: 'demo.comprehensive.completed', entityType: 'branch',
        entityId: branchId, requestId: randomUUID(), occurredAt: now });
    }
    const orderId = placeOrders(db, context, products, { ...customer, ...profile }, courier.userId, now, bank);
    if (comprehensive) addTodayCashSale(db, { context, now, products, customer: { ...customer, ...profile },
      cashier: accounts.find(a => a.role === 'cashier') });
    const storageKey = randomUUID();
    const [mimeType, bytes] = validatePrescriptionImageBytes('image/png', readFileSync(join(here, 'fixtures', 'demo-prescription.png')));
    const file = prescriptionFile(storageDir, storageKey);
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    createdFile = file;
    createPrescriptionRecord(db, { ...command(context), userId: profile.userId, orderId, storageKey,
      mimeType, sizeBytes: bytes.length, contentHash: createHash('sha256').update(bytes).digest('hex'), now });
    appendAuditEvent(db, { actorUserId, branchId, action: 'demo.seed.completed', entityType: 'branch',
      entityId: branchId, requestId: randomUUID(), occurredAt: now });
    connection.exec('COMMIT');
    return [...staff, customer, ...extraCustomers, ...extraAccounts];
  } catch (error) {
    if (connection.isTransaction) connection.exec('ROLLBACK');
    if (createdFile) unlinkSync(createdFile);
    for (const remove of cleanup) await remove();
    throw error;
  } finally {
    connection.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const accounts = await seedDemo();
    if (!accounts.length) console.log('البيانات التجريبية موجودة بالفعل. لم يتغير أي سجل.');
    else {
      console.log(process.argv.includes('--comprehensive') ? 'تم إعداد بيانات العرض. احفظ كلمة المرور التي أدخلتها في مكان آمن.'
        : 'تم إعداد بيانات العرض. احفظ معلومات الدخول الآن، لن تُعرض كلمات المرور مجدداً.');
      for (const { label, phone, password } of accounts) console.log(process.argv.includes('--comprehensive')
        ? `${label}: ${phone} (كلمة المرور التي أدخلتها)` : `${label}: ${phone}  ${password}`);
    }
  } catch (error) {
    console.error('تعذر إعداد بيانات العرض:', error.message);
    process.exitCode = 1;
  }
}
