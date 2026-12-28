/** Build a descriptive PDF filename without characters browsers reject. */
export function printFilename(...parts: Array<string | null | undefined>): string {
  const cleaned = parts
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .map((part) =>
      part
        .replace(/[\\/:*?"<>|]+/g, '')
        .replace(/[\u0000-\u001f]+/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-'),
    )
    .filter(Boolean);
  return cleaned.join('_') || 'مستند';
}
