function asciiDigits(value) {
  return String(value ?? '').replace(/[٠-٩۰-۹]/g, digit => {
    const n = digit.charCodeAt(0);
    return String(n >= 0x06f0 ? n - 0x06f0 : n - 0x0660);
  });
}
export function normalizeYemeniPhone(value) {
  const raw = asciiDigits(value).trim();
  if (!raw || raw.length > 32) return null;
  const digits = raw.replace(/[^0-9]/g, '');
  let local = digits;
  if (digits.startsWith('00967')) local = digits.slice(5);
  else if (digits.startsWith('967')) local = digits.slice(3);
  else if (digits.startsWith('0')) local = digits.slice(1);
  return /^(70|71|73|77|78)\\d{7}$/.test(local) ? '+967' + local : null;
}
