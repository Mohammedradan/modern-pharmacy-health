import { api, startWorkspace } from './platform-shell.js';
import { installCustomerRegistrationAdmin } from './customer-registration-admin.js';
const $ = selector => document.querySelector(selector);
const state = { branches: [], branchId: '', customers: [], searchTimer: null, status: '' };
function showMessage(text, error = false) { const box = $('#message'); box.textContent = text; box.className = 'message visible' + (error ? ' error' : ''); clearTimeout(showMessage.timer); showMessage.timer = setTimeout(() => { box.className = 'message'; }, 5000); }
function formatDate(value) { if (!value) return '—'; const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('ar-YE', { dateStyle: 'medium', timeStyle: 'short' }).format(date); }
const route = (suffix = '') => `/branches/${encodeURIComponent(state.branchId)}/customers${suffix}`;
async function loadBranches() {
 const result = await api.request('/branches'); state.branches = result.branches || []; const select = $('#branch-select'); select.replaceChildren();
 for (const b of state.branches) { const option = document.createElement('option'); option.value = b.id; option.textContent = b.name; select.append(option); }
 if (!state.branches.length) { $('#customers').textContent = 'لا توجد فروع متاحة لحسابك.'; return; }
  const preferred = state.branches.find(b => b.isDefault) || state.branches[0]; state.branchId = preferred.id; select.value = state.branchId; applyBranchPermissions(); await loadCustomers();
}
async function loadCustomers(search = $('#customer-search').value) {
 if (!state.branchId) return; const params = new URLSearchParams({ limit: '100' }); if (search.trim()) params.set('search', search.trim()); if (state.status) params.set('status', state.status);
 $('#customers').setAttribute('aria-busy', 'true'); try { const result = await api.request(route() + '?' + params); state.customers = result.customers || []; renderCustomers(); } finally { $('#customers').removeAttribute('aria-busy'); }
}
function currentBranch(){return state.branches.find(branch=>branch.id===state.branchId)||{};}
function applyBranchPermissions(){const branch=currentBranch();$('#create-customer-toggle').hidden=!branch.canCreate;$('#create-customer-form').hidden=true;}
function button(text, cls, action) { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.addEventListener('click', () => action(b)); return b; }
function renderCustomers() {
 const container = $('#customers'); container.replaceChildren();
 if (!state.customers.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'لا توجد حسابات تطابق البحث والفرع المحددين.'; container.append(empty); return; }
 for (const c of state.customers) {
  const item = document.createElement('article'); item.className = 'customer-card history-item'; const heading = document.createElement('div'); heading.className = 'customer-card-heading';
  const identity = document.createElement('div'); const title = document.createElement('strong'); title.textContent = c.displayName; const phone = document.createElement('bdi'); phone.className = 'customer-phone'; phone.textContent = c.phone || 'لا يوجد رقم هاتف'; identity.append(title, phone);
  const badge = document.createElement('span'); badge.className = 'account-status status-' + c.status; badge.textContent = ({ active: 'نشط', suspended: 'موقوف', pending: 'بانتظار التفعيل' })[c.status] || 'غير مرتبط'; heading.append(identity, badge);
  const meta = document.createElement('p'); meta.className = 'muted customer-meta'; meta.textContent = `الفرع: ${c.branchName || '—'}  ·  ${c.orderCount || 0} طلب  ·  آخر دخول: ${formatDate(c.lastLoginAt)}`;
  const controls = document.createElement('div'); controls.className = 'customer-actions';
  if (!c.accountLinked) controls.append(button('إنشاء الحساب وربطه', 'secondary', b => provisionAccount(c, b)));
  else if (c.needsActivation) { if(currentBranch().canCreate) controls.append(button('إصدار رمز التفعيل', 'secondary', b => issueEnrollment(c, b))); }
  else if (currentBranch().canManageAccounts) {
   controls.append(button(c.status === 'suspended' ? 'إعادة التفعيل' : 'إيقاف الحساب', c.status === 'suspended' ? 'secondary' : 'danger-button', async b => {
    b.disabled = true; try { await api.request(route(`/${encodeURIComponent(c.id)}/status`), { method: 'PATCH', body: { isActive: c.status === 'suspended' } }); showMessage(c.status === 'suspended' ? 'تمت إعادة تفعيل الحساب.' : 'تم إيقاف الحساب وإنهاء جلساته النشطة.'); await loadCustomers(); } catch(e) { showMessage(e.message || 'تعذر تغيير حالة الحساب.', true); b.disabled = false; }
   }));
   controls.append(button('إعادة تعيين كلمة المرور', 'secondary', b => resetPassword(c, b)));
   controls.append(button('تعديل البيانات', 'text-button', () => editCustomer(c)));
  }
  item.append(heading, meta, controls); container.append(item);
 }
}
function displayEnrollment(result, phone = '') {
 $('#enrollment-panel').hidden = false; $('#enrollment-user-id').value = result.userId || ''; $('#enrollment-token').value = result.enrollmentToken || '';
 $('#enrollment-expiry').textContent = result.expiresAt ? 'ينتهي الرمز في: ' + formatDate(result.expiresAt) : 'لم يصدر رمز تفعيل بعد.';
 const link = new URL('/enroll.html', location.origin); if (result.userId) link.searchParams.set('userId', result.userId); else if (phone) link.searchParams.set('identifier', phone); link.searchParams.set('enrollmentToken', result.enrollmentToken || '');
 $('#activation-link').value = link.href; $('#enrollment-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function provisionAccount(c, b) {
 const verificationNote = $('#verification-note').value.trim(); if (verificationNote.length < 8) return showMessage('أدخل ملاحظة التحقق من الهوية ورقم الهاتف.', true);
 b.disabled = true; try { const r = await api.request(route('/' + encodeURIComponent(c.id) + '/account-provision'), { method: 'POST', body: { verificationNote } });
  if (r.result.enrollmentIssued) { displayEnrollment(r.result); showMessage('تم إنشاء الحساب وإصدار رابط تفعيل لمرة واحدة.'); } else showMessage('تم ربط الحساب.'); await loadCustomers();
 } catch(e) { showMessage(e.message || 'تعذر إنشاء الحساب.', true); } finally { b.disabled = false; }
}
async function issueEnrollment(c, b) { b.disabled = true; try { const r = await api.request(route('/' + encodeURIComponent(c.id) + '/credential-enrollment'), { method: 'POST', body: {} }); displayEnrollment(r.result); showMessage('تم إصدار رمز جديد وإبطال الرمز السابق.'); } catch(e) { showMessage(e.message || 'تعذر إصدار الرمز.', true); } finally { b.disabled = false; } }
async function resetPassword(c, b) { b.disabled = true; try { const r = await api.request(route('/' + encodeURIComponent(c.id) + '/password'), { method: 'POST', body: {} }); displayEnrollment(r.result, c.phone); showMessage('تم إبطال الجلسات وإصدار رابط تعيين كلمة مرور لمرة واحدة.'); await loadCustomers(); } catch(e) { showMessage(e.message || 'تعذر إعادة التعيين.', true); } finally { b.disabled = false; } }
function editCustomer(c) {
 state.editingCustomer = c; const dialog=$('#edit-customer-dialog'),form=$('#edit-customer-form');
 form.elements.displayName.value=c.displayName;form.elements.phone.value=c.phone||'';const select=$('#edit-customer-branch');select.replaceChildren();
 for(const branch of state.branches)select.add(new Option(branch.name,branch.id));select.value=state.branches.some(b=>b.id===state.branchId)?state.branchId:'';dialog.showModal();$('#edit-customer-name').focus();
}
$('#cancel-edit-customer').addEventListener('click',()=>$('#edit-customer-dialog').close());
$('#edit-customer-form').addEventListener('submit',async event=>{event.preventDefault();const b=event.currentTarget.querySelector('[type=submit]'),data=Object.fromEntries(new FormData(event.currentTarget));b.disabled=true;try{await api.request(route('/'+encodeURIComponent(state.editingCustomer.id)),{method:'PATCH',body:data});$('#edit-customer-dialog').close();showMessage('تم تحديث بيانات العميل والفرع المرتبط.');await loadCustomers();}catch(error){showMessage(error.message||'تعذر تحديث بيانات العميل.',true);}finally{b.disabled=false;}});
$('#branch-select').addEventListener('change', async e => { state.branchId = e.target.value; $('#enrollment-panel').hidden = true; applyBranchPermissions(); await loadCustomers(); });
$('#customer-status-filter').addEventListener('change', e => { state.status = e.target.value; loadCustomers().catch(err => showMessage(err.message, true)); });
$('#customer-search').addEventListener('input', () => { clearTimeout(state.searchTimer); state.searchTimer = setTimeout(() => loadCustomers().catch(e => showMessage(e.message, true)), 250); });
$('#verification-note').addEventListener('input', renderCustomers);
$('#copy-activation-link').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#activation-link').value); showMessage('تم نسخ رابط التفعيل.'); } catch { showMessage('تعذر النسخ؛ انسخ الرابط يدوياً.', true); } });
$('#create-customer-toggle').addEventListener('click', () => { const f = $('#create-customer-form'); f.hidden = !f.hidden; if (!f.hidden) f.elements.displayName.focus(); });
$('#toggle-initial-password').addEventListener('click', e => { const slot=$('#initial-password-slot'); if(slot.firstChild){slot.replaceChildren();e.currentTarget.textContent='أريد تفعيل الحساب بكلمة مرور الآن';return;} const label=document.createElement('label');label.textContent='كلمة المرور الأولية (12 حرفاً على الأقل)';const input=document.createElement('input');input.name='password';input.type='password';input.minLength=12;input.autocomplete='new-password';input.placeholder='كلمة مرور قوية يختارها العميل';label.append(input);slot.append(label);e.currentTarget.textContent='استخدام رابط تفعيل لمرة واحدة';input.focus(); });
$('#cancel-create-customer').addEventListener('click', () => { $('#create-customer-form').hidden = true; });
$('#create-customer-form').addEventListener('submit', async e => { e.preventDefault(); const f=e.currentTarget, button=f.querySelector('[type=submit]'), data=Object.fromEntries(new FormData(f)); if (data.password && data.password.length < 12) return showMessage('كلمة المرور يجب أن تتكون من 12 حرفاً على الأقل.', true); if (!data.password) delete data.password; button.disabled=true; try { const r=await api.request(route(),{method:'POST',body:data}); showMessage('تم إنشاء حساب العميل ' + (data.password ? 'وتفعيله.' : 'وإصدار رمز تفعيله.')); if(r.result.enrollmentToken) displayEnrollment(r.result); f.reset(); f.hidden=true; await loadCustomers(); } catch(err) { showMessage(err.message || 'تعذر إنشاء الحساب.',true); } finally { button.disabled=false; } });
startWorkspace(async user => {
 await loadBranches();
 await installCustomerRegistrationAdmin(user, state.branches);
}, { shell: 'admin' });
