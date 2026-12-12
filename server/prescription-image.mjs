const MAX_PRESCRIPTION_BYTES=5*1024*1024;
const PNG_SIGNATURE=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);

function crc32(bytes) {
  let crc=0xffffffff;
  for (const byte of bytes) {
    crc^=byte;
    for (let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}

function validPng(bytes) {
  if (bytes.length<45 || !bytes.subarray(0,8).equals(PNG_SIGNATURE)) return false;
  let offset=8, seenHeader=false, seenData=false, seenEnd=false;
  while (offset+12<=bytes.length) {
    const length=bytes.readUInt32BE(offset);
    const end=offset+12+length;
    if (end>bytes.length) return false;
    const type=bytes.toString('ascii',offset+4,offset+8);
    const payload=bytes.subarray(offset+4,offset+8+length);
    if (crc32(payload)!==bytes.readUInt32BE(offset+8+length)) return false;
    if (!seenHeader) {
      if (type!=='IHDR'||length!==13) return false;
      seenHeader=true;
    } else if (type==='IHDR') return false;
    if (type==='IDAT') seenData=true;
    if (type==='IEND') {
      if (length!==0 || end!==bytes.length) return false;
      seenEnd=true;
      break;
    }
    offset=end;
  }
  return seenHeader&&seenData&&seenEnd;
}

function validJpeg(bytes) {
  if (bytes.length<4 || bytes[0]!==0xff || bytes[1]!==0xd8 ||
      bytes[2]!==0xff || bytes.at(-2)!==0xff || bytes.at(-1)!==0xd9) return false;
  return true;
}

export function parsePrescriptionImage(data) {
  if (!data) return null;
  if (typeof data!=='string') throw Object.assign(new Error('اختر صورة بصيغة JPG أو PNG.'),{status:400});
  const parsed=/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
  if (!parsed || parsed[2].length%4!==0) throw Object.assign(new Error('اختر صورة بصيغة JPG أو PNG.'),{status:400});
  const encoded=parsed[2];
  if (encoded.length>Math.ceil(MAX_PRESCRIPTION_BYTES/3)*4) throw Object.assign(new Error('الحد الأقصى للصورة 5 ميغابايت.'),{status:413});
  const bytes=Buffer.from(encoded,'base64');
  if (!bytes.length || bytes.length>MAX_PRESCRIPTION_BYTES) throw Object.assign(new Error('الحد الأقصى للصورة 5 ميغابايت.'),{status:413});
  if (bytes.toString('base64')!==encoded) throw Object.assign(new Error('تعذر قراءة صورة الوصفة.'),{status:400});
  const valid=parsed[1]==='image/png'?validPng(bytes):validJpeg(bytes);
  if (!valid) throw Object.assign(new Error('تعذر قراءة صورة الوصفة.'),{status:400});
  return [parsed[1],bytes];
}
