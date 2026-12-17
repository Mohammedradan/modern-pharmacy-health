import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const customerHtml=readFileSync(new URL('../public/customer-prescriptions.html',import.meta.url),'utf8');
const customerScript=readFileSync(new URL('../public/customer-prescriptions.js',import.meta.url),'utf8');
const customerUploadCss=readFileSync(new URL('../public/prescription-upload.css',import.meta.url),'utf8');
const staffHtml=readFileSync(new URL('../public/prescriptions.html',import.meta.url),'utf8');
const staffScript=readFileSync(new URL('../public/prescriptions.js',import.meta.url),'utf8');
const patientHtml=readFileSync(new URL('../public/treatment-request.html',import.meta.url),'utf8');
const patientScript=readFileSync(new URL('../public/treatment-request.js',import.meta.url),'utf8');
const reviewScript=readFileSync(new URL('../public/treatment-review.js',import.meta.url),'utf8');
const chatScript=readFileSync(new URL('../public/treatment-chat.js',import.meta.url),'utf8');
const featureCss=readFileSync(new URL('../public/treatment-request.css',import.meta.url),'utf8');
const storefrontHtml=readFileSync(new URL('../public/storefront.html',import.meta.url),'utf8');

function count(source,pattern){return [...source.matchAll(pattern)].length;}

test('customer prescription page uploads only bounded JPEG/PNG bytes and reads only private customer images',()=>{
 assert.match(customerHtml,/accept="image\/jpeg,image\/png"/);
 assert.match(customerHtml,/id="order-id"/);
 assert.match(customerScript,/startWorkspace\(/);
 assert.match(customerScript,/rawBody:file/);
 assert.match(customerScript,/contentType:file\.type/);
 assert.match(customerScript,/function commandKey\(form\)/);
 assert.match(customerHtml,/id="choose-camera"/);
 assert.match(customerHtml,/id="choose-gallery"/);
 assert.match(customerHtml,/capture="environment"/);
 assert.match(customerHtml,/id="image-selection"[^>]*hidden/);
 assert.match(customerHtml,/id="remove-image"/);
 assert.match(customerHtml,/التقاط صورة أخرى/);
 assert.match(customerHtml,/اختيار صورة أخرى/);
 assert.match(customerScript,/function setSelectedFile\(file\)/);
 assert.match(customerScript,/ALLOWED_IMAGE_TYPES/);
 assert.match(customerScript,/MAX_FILE_BYTES = 5 \* 1024 \* 1024/);
 assert.match(customerScript,/idempotencyKey: commandKey\(uploadForm\)/);
 assert.match(customerScript,/resetCommandKey\(uploadForm\)/);
 assert.match(customerScript,/URL\.createObjectURL\(file\)/);
 assert.match(customerScript,/URL\.revokeObjectURL/);
 assert.match(customerScript,/حالة غير معروفة/);
 assert.match(customerUploadCss,/min-height: 48px/);
 assert.match(customerUploadCss,/prescription-selection-preview/);
 assert.doesNotMatch(customerScript,/localStorage|sessionStorage|data:image|innerHTML/);
 assert.match(customerScript,/تم إرسال الوصفة، لكن تعذر تحديث السجل/);
 assert.match(customerScript,/5\*1024\*1024/);
 assert.match(customerScript,/responseType:'blob'/);
 assert.match(customerScript,/URL\.revokeObjectURL/);
 assert.match(customerScript,/\/customer\/prescriptions/);
 assert.doesNotMatch(customerScript,/localStorage|sessionStorage|data:image|\/api\/orders/);
});

test('pharmacist review page uses the separate permission-protected queue and requires a rejection reason',()=>{
 assert.match(staffHtml,/id="queue"/);
 assert.match(staffScript,/startWorkspace\(/);
 assert.match(staffScript,/api\.request\('\/prescriptions'/);
 assert.match(staffScript,/\/review\//);
 assert.match(staffScript,/\/review\//);
 assert.match(staffScript,/decision==='rejected'&&note\.length<8/);
 assert.match(staffScript,/responseType:'blob'/);
 assert.match(staffScript,/if\(item\.order\)/);
 assert.match(staffScript,/item\.order\.lines/);
 assert.match(staffScript,/قارن الوصفة المرفقة/);
 assert.match(staffScript,/URL\.revokeObjectURL/);
 assert.doesNotMatch(staffScript,/localStorage|sessionStorage|\/api\/orders/);
});


test('patient treatment screen offers the three intake modes, private preview and the status rail',()=>{
  assert.match(patientHtml,/accept="image\/\*"/);
  assert.match(patientHtml,/data-mode="prescription_image"/);
  assert.match(patientHtml,/data-mode="medicine_name"/);
  assert.match(patientHtml,/data-mode="symptom_consultation"/);
  assert.match(patientHtml,/id="age-group"/);
  assert.match(patientHtml,/id="allergies"/);
  assert.match(patientHtml,/id="chronic-conditions"/);
  assert.match(patientHtml,/لا تُغني عن الطبيب/);
  assert.match(patientScript,/startWorkspace\(/);
  assert.match(patientScript,/5 \* 1024 \* 1024/);
  assert.match(patientScript,/responseType: 'blob'/);
  assert.match(patientScript,/URL\.revokeObjectURL/);
  assert.match(patientScript,/createTreatmentChat\(/);
  assert.match(patientScript,/اعتماد وإتمام الطلب/);
  assert.match(patientScript,/\['submitted', 'تم الإرسال'\]/);
  assert.match(patientScript,/\/customer\/treatment-requests/);
  assert.match(patientScript,/idempotencyKey: submitCommandKey\(payload\)/);
  assert.match(patientScript,/idempotencyKey: approveCommandKey\(/);
  assert.doesNotMatch(patientScript,/idempotencyKey:\s*newKey\(\)/);
  assert.match(patientScript,/requestForm\.addEventListener\('input', resetSubmitKey\)/);
  assert.match(patientScript,/requestForm\.addEventListener\('change', resetSubmitKey\)/);
  assert.match(patientScript,/const box = \$\('message'\);/);
  assert.doesNotMatch(patientScript,/\$\('#message'\)/);
  assert.match(patientScript,/تم إرسال طلب العلاج بنجاح، لكن تعذر تحديث قائمة الطلبات/);
  assert.match(patientScript,/تم اعتماد التسعيرة بنجاح، لكن تعذر تحديث قائمة الطلبات/);
  assert.doesNotMatch(patientScript,/innerHTML/);
  assert.doesNotMatch(patientScript,/localStorage|sessionStorage|data:image/);
});

test('the shared conversation polls lightly, pauses when hidden and never renders markup',()=>{
  assert.match(chatScript,/POLL_INTERVAL_MS=10000/);
  assert.match(chatScript,/after_id/);
  assert.match(chatScript,/visibilitychange/);
  assert.match(chatScript,/document\.hidden/);
  assert.match(chatScript,/textContent/);
  assert.match(chatScript,/responseType:'blob'/);
  assert.match(chatScript,/URL\.revokeObjectURL/);
  assert.match(chatScript,/المحادثة مغلقة للقراءة فقط/);
  assert.doesNotMatch(chatScript,/innerHTML/);
  assert.doesNotMatch(chatScript,/WebSocket|socket\.io|EventSource/);
  assert.doesNotMatch(chatScript,/localStorage|sessionStorage/);
});

test('the pharmacist board keeps the queue filters, review tools and canned replies without innerHTML',()=>{
  for(const filter of ['all','new','unread','awaiting_patient','needs_info','completed']){
    assert.match(reviewScript,new RegExp("'" + filter + "'"));
  }
  assert.match(reviewScript,/zoom/);
  assert.match(reviewScript,/rotate/);
  assert.match(reviewScript,/verify-prescription/);
  assert.match(reviewScript,/\/quote'/);
  assert.match(reviewScript,/\/reject'/);
  assert.match(reviewScript,/\/request-info'/);
  assert.match(reviewScript,/يرجى توضيح العمر أو الوزن لتأكيد الجرعة/);
  assert.match(reviewScript,/يرجى إرسال صورة أوضح لاسم الدواء بالروشتة/);
  assert.match(reviewScript,/createTreatmentChat\(/);
  assert.doesNotMatch(reviewScript,/innerHTML/);
  assert.match(staffScript,/from '\.\/treatment-review\.js'/);
  assert.match(staffHtml,/treatment-request\.css/);
  assert.match(staffHtml,/data-requires="treatment_requests\.read"/);
});

test('the storefront links the treatment screen and the feature stays CSS-isolated',()=>{
  assert.match(storefrontHtml,/href="\/treatment-request\.html"/);
  assert.match(storefrontHtml,/treatment-request\.css/);
  assert.match(featureCss,/--brand/);
  assert.doesNotMatch(featureCss,/@import|innerHTML|position: fixed;\s*top: 0/);
  assert.equal(count(featureCss,/\.treatment-entry \{/g),1);
});
