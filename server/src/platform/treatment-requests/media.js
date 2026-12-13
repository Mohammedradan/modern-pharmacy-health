import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile,readFile,unlink,chmod,realpath} from 'node:fs/promises';
import {join,relative,resolve,sep} from 'node:path';

/**
 * Private medical media for treatment requests and their embedded chat.
 *
 * Hard rules enforced here (and asserted by tests):
 *  - only JPEG / PNG / WebP / PDF byte signatures are accepted;
 *  - a maximum of 5 MiB per file;
 *  - files are stored under server/data/private (never under public/) with a
 *    random UUID name and mode 0600 inside a 0700 directory;
 *  - the stored MIME type always comes from the verified signature, never from
 *    the client-declared Content-Type;
 *  - a controlled MIME mismatch (e.g. a JPEG labelled image/png) is tolerated
 *    and resolved to the real type instead of being trusted.
 */

export const MAX_TREATMENT_ATTACHMENT_BYTES=5*1024*1024;
export const TREATMENT_ATTACHMENT_MIME_TYPES=Object.freeze(['image/jpeg','image/png','image/webp','application/pdf']);

const PNG_SIGNATURE=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
const PDF_SIGNATURE=Buffer.from('%PDF-');

export class TreatmentAttachmentError extends Error {
  constructor(message,status=400){super(message);this.name='TreatmentAttachmentError';this.status=status;}
}

function sniff(bytes){
  if(bytes.length>=8&&bytes.subarray(0,8).equals(PNG_SIGNATURE))return 'image/png';
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'image/jpeg';
  if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
  if(bytes.length>=5&&bytes.subarray(0,5).equals(PDF_SIGNATURE))return 'application/pdf';
  return null;
}

/**
 * Validates declared MIME type, byte size and the real file signature.
 * Returns the trusted MIME type derived from the signature.
 */
export function validateTreatmentAttachment({mimeType,bytes}){
  const declared=String(mimeType||'').split(';')[0].trim().toLowerCase();
  if(!TREATMENT_ATTACHMENT_MIME_TYPES.includes(declared)){
    throw new TreatmentAttachmentError('أنواع المرفقات المسموحة هي JPG أو PNG أو WebP أو PDF فقط.',415);
  }
  if(!Buffer.isBuffer(bytes)||bytes.length<1) throw new TreatmentAttachmentError('تعذر قراءة الملف المرفق.',400);
  if(bytes.length>MAX_TREATMENT_ATTACHMENT_BYTES) throw new TreatmentAttachmentError('الحد الأقصى للمرفق 5 ميغابايت.',413);
  const detected=sniff(bytes);
  if(detected===null) throw new TreatmentAttachmentError('محتوى الملف لا يطابق صورة أو مستنداً طبياً صالحاً.',400);
  if(detected!==declared){
    throw new TreatmentAttachmentError('نوع الملف المعلن لا يطابق محتواه الفعلي.',415);
  }
  return detected;
}

export function attachmentDigest(bytes){return createHash('sha256').update(bytes).digest('hex');}

function inside(parent,child){
  const rel=relative(parent,child);
  return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!rel.startsWith(sep));
}

function safeKey(value){
  if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)){
    throw new TreatmentAttachmentError('مفتاح المرفق غير صالح.',404);
  }
  return value.toLowerCase();
}

export function attachmentExtension(mimeType){
  return ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','application/pdf':'pdf'})[mimeType]||'bin';
}

export function createTreatmentMediaStore({storageDir,publicDir}={}){
  if(typeof storageDir!=='string'||!storageDir.trim())throw new TypeError('A private storage directory is required.');
  const root=resolve(storageDir);
  const publicRoot=resolve(publicDir||join(root,'..','public'));
  const directory=join(root,'treatment-requests');

  async function ensureDirectory(){
    await mkdir(directory,{recursive:true,mode:0o700});
    await chmod(root,0o700);
    await chmod(directory,0o700);
    const [realRoot,realDirectory,realPublic]=await Promise.all([
      realpath(root),realpath(directory),realpath(publicRoot).catch(()=>null)
    ]);
    if(!inside(realRoot,realDirectory)) throw new Error('Treatment media must stay inside the private root.');
    if(realPublic!==null&&(inside(realPublic,realRoot)||inside(realPublic,realDirectory))){
      throw new Error('Treatment media storage must remain outside the public directory.');
    }
    return realDirectory;
  }

  async function save({mimeType,bytes}){
    const verified=validateTreatmentAttachment({mimeType,bytes});
    const realDirectory=await ensureDirectory();
    const key=randomUUID();
    await writeFile(join(realDirectory,key+'.bin'),bytes,{flag:'wx',mode:0o600});
    return {storageKey:key,mimeType:verified,sizeBytes:bytes.length};
  }

  async function load(storageKey){
    const realDirectory=await ensureDirectory();
    try{return await readFile(join(realDirectory,safeKey(storageKey)+'.bin'));}
    catch{throw new TreatmentAttachmentError('المرفق غير متاح.',404);}
  }

  async function remove(storageKey){
    try{const realDirectory=await ensureDirectory();await unlink(join(realDirectory,safeKey(storageKey)+'.bin'));}
    catch{}
  }

  return Object.freeze({save,load,remove,ensureDirectory,safeKey});
}
