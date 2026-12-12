import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePrescriptionImage } from '../prescription-image.mjs';

function crc32(bytes) {
  let crc=0xffffffff;
  for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
  return (crc^0xffffffff)>>>0;
}
function chunk(type,data) {
  const name=Buffer.from(type),length=Buffer.alloc(4),crc=Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body=Buffer.concat([name,data]);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length,body,crc]);
}
function png() {
  const signature=Buffer.from([137,80,78,71,13,10,26,10]);
  const header=Buffer.alloc(13);
  header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);
  header[8]=8;header[9]=6;header[10]=0;header[11]=0;header[12]=0;
  return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',Buffer.from([0x78,0x9c,0x63,0,0,2,0,1])),chunk('IEND',Buffer.alloc(0))]);
}
const dataUri=(mime,bytes)=>'data:'+mime+';base64,'+bytes.toString('base64');

test('accepts structurally valid PNG and JPEG prescription images',()=>{
  const pngBytes=png(),jpegBytes=Buffer.from([
    0xff,0xd8,0xff,0xc0,0,11,8,0,1,0,1,1,1,0x11,0,
    0xff,0xda,0,8,1,1,0,0,0x3f,0,0,0xff,0xd9
  ]);
  const parsedPng=parsePrescriptionImage(dataUri('image/png',pngBytes));
  const parsedJpeg=parsePrescriptionImage(dataUri('image/jpeg',jpegBytes));
  assert.equal(parsedPng[0],'image/png');assert.deepEqual(parsedPng[1],pngBytes);
  assert.equal(parsedJpeg[0],'image/jpeg');assert.deepEqual(parsedJpeg[1],jpegBytes);
});

test('allows an omitted optional image but rejects unsupported and malformed data URIs',()=>{
  assert.equal(parsePrescriptionImage(null),null);
  for(const value of ['not-an-image','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,@@@=','data:image/png;base64,YQ'])
    assert.throws(()=>parsePrescriptionImage(value),{status:400});
});

test('rejects MIME/signature mismatch, truncated images, corrupt PNG chunks and trailing payloads',()=>{
  const bytes=png();
  assert.throws(()=>parsePrescriptionImage(dataUri('image/jpeg',bytes)),{status:400});
  assert.throws(()=>parsePrescriptionImage(dataUri('image/png',bytes.subarray(0,bytes.length-4))),{status:400});
  const corrupt=Buffer.from(bytes);corrupt[corrupt.length-5]^=1;
  assert.throws(()=>parsePrescriptionImage(dataUri('image/png',corrupt)),{status:400});
  assert.throws(()=>parsePrescriptionImage(dataUri('image/png',Buffer.concat([bytes,Buffer.from('extra')]))),{status:400});
  assert.throws(()=>parsePrescriptionImage(dataUri('image/jpeg',Buffer.from([0xff,0xd8,0xff,0xe0,0,2,0xff,0xd9]))),{status:400});
});

test('rejects prescription images larger than five mebibytes before storage',()=>{
  const oversized=Buffer.alloc(5*1024*1024+1,0x41);
  assert.throws(()=>parsePrescriptionImage(dataUri('image/png',oversized)),{status:413});
});
