/**
 * Registration field schema shared by the visual builder and the advanced JSON
 * editor. The rules mirror `parseFieldsSchema` on the server so a schema that
 * passes here is stored unchanged and never silently repaired on save.
 */
export const fieldTypeOptions = [
  { value: 'text', label: 'نص' },
  { value: 'number', label: 'رقم' },
  { value: 'date', label: 'تاريخ' },
  { value: 'select', label: 'قائمة خيارات' },
  { value: 'boolean', label: 'نعم / لا' },
] as const;

export type FieldType = (typeof fieldTypeOptions)[number]['value'];

export type CustomField = {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  maxLength: number;
  /** Only meaningful for `select`; always empty for every other type. */
  options: string[];
  /** Empty string means "no default". Stored as a string for every type. */
  defaultValue: string;
};

export const defaultMaxLength = 240;
export const keyPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const maxOptions = 40;
const labelMax = 64;
const optionMax = 64;

export const fieldTypeLabel = (type: FieldType) =>
  fieldTypeOptions.find((option) => option.value === type)?.label ?? type;

const isType = (value: unknown): value is FieldType =>
  fieldTypeOptions.some((option) => option.value === value);

/** Adds a new empty field whose key never collides with an existing one. */
export function blankField(taken: readonly CustomField[]): CustomField {
  const keys = new Set(taken.map((field) => field.key));
  let index = taken.length + 1;
  while (keys.has('field' + index)) index += 1;
  return {
    key: 'field' + index,
    label: '',
    type: 'text',
    required: false,
    maxLength: defaultMaxLength,
    options: [],
    defaultValue: '',
  };
}

/** Maps a stored/served field onto the editable shape without dropping data. */
export function toEditable(raw: unknown): CustomField | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const type: FieldType = isType(entry.type) ? entry.type : 'text';
  const options = Array.isArray(entry.options)
    ? entry.options.filter((option): option is string => typeof option === 'string')
    : [];
  return {
    key: typeof entry.key === 'string' ? entry.key : '',
    label: typeof entry.label === 'string' ? entry.label : '',
    type,
    required: entry.required === true,
    maxLength:
      typeof entry.maxLength === 'number' && Number.isInteger(entry.maxLength)
        ? entry.maxLength
        : defaultMaxLength,
    options: type === 'select' ? options : [],
    defaultValue:
      typeof entry.defaultValue === 'string' || typeof entry.defaultValue === 'number'
        ? String(entry.defaultValue)
        : entry.defaultValue === true
          ? 'true'
          : entry.defaultValue === false
            ? 'false'
            : '',
  };
}

export const editableFields = (raw: readonly unknown[] | undefined): CustomField[] =>
  (raw ?? []).flatMap((entry) => {
    const field = toEditable(entry);
    return field ? [field] : [];
  });

/** Per-field validation errors; the message prefix names the field position. */
export function validateFields(fields: readonly CustomField[]): string[] {
  const errors: string[] = [];
  const seen = new Map<string, number>();
  fields.forEach((field, index) => {
    const position = `الحقل ${index + 1}`;
    const label = field.label.trim();
    if (!label || label.length > labelMax) {
      errors.push(`${position}: الاسم مطلوب وبحد أقصى ${labelMax} حرفًا.`);
    }
    if (!keyPattern.test(field.key)) {
      errors.push(`${position}: المفتاح يبدأ بحرف إنجليزي ويحتوي أحرفًا وأرقامًا و _ أو - فقط.`);
    } else if (seen.has(field.key)) {
      errors.push(`${position}: المفتاح «${field.key}» مستخدم في الحقل ${(seen.get(field.key) ?? 0) + 1}.`);
    } else {
      seen.set(field.key, index);
    }
    if (!Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 500) {
      errors.push(`${position}: طول القيمة يجب أن يكون بين 1 و500.`);
    }
    if (field.type === 'select') {
      if (!field.options.length || field.options.length > maxOptions) {
        errors.push(`${position}: أضف بين خيار واحد و${maxOptions} خيارًا.`);
      } else if (field.options.some((option) => !option.trim() || option.length > optionMax)) {
        errors.push(`${position}: كل خيار مطلوب وبحد أقصى ${optionMax} حرفًا.`);
      } else if (new Set(field.options).size !== field.options.length) {
        errors.push(`${position}: الخيارات مكررة.`);
      }
    }
    const fallback = field.defaultValue.trim();
    if (fallback) {
      if (fallback.length > field.maxLength) errors.push(`${position}: القيمة الافتراضية أطول من الحد.`);
      if (field.type === 'number' && !/^-?\d+$/.test(fallback)) errors.push(`${position}: القيمة الافتراضية يجب أن تكون عددًا صحيحًا.`);
      if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(fallback)) errors.push(`${position}: القيمة الافتراضية يجب أن تكون بتاريخ YYYY-MM-DD.`);
      if (field.type === 'boolean' && !['true', 'false'].includes(fallback)) errors.push(`${position}: القيمة الافتراضية يجب أن تكون نعم أو لا.`);
      if (field.type === 'select' && !field.options.includes(fallback)) errors.push(`${position}: القيمة الافتراضية يجب أن تكون أحد الخيارات.`);
    }
  });
  return errors;
}

export type FieldSchemaJson = {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  maxLength: number;
  options?: string[];
  defaultValue?: string;
};

/** The exact payload shape the API expects: no empty options or defaults. */
export function toSchema(fields: readonly CustomField[]): FieldSchemaJson[] {
  return fields.map((field) => {
    const entry: FieldSchemaJson = {
      key: field.key,
      label: field.label.trim(),
      type: field.type,
      required: field.required,
      maxLength: field.maxLength,
    };
    if (field.type === 'select') entry.options = field.options.map((option) => option.trim());
    const fallback = field.defaultValue.trim();
    if (fallback) entry.defaultValue = fallback;
    return entry;
  });
}

export const schemaJson = (fields: readonly CustomField[]) => JSON.stringify(toSchema(fields), null, 2);

export type JsonParseResult =
  | { ok: true; fields: CustomField[] }
  | { ok: false; error: string };

/**
 * Parses the advanced editor text. Structural problems are reported with the
 * offending field position so the administrator can fix the JSON in place.
 */
export function parseSchemaJson(text: string): JsonParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'الصياغة ليست JSON صحيحًا.' };
  }
  if (!Array.isArray(parsed)) return { ok: false, error: 'يجب أن يكون الجذر مصفوفة حقول.' };
  const fields: CustomField[] = [];
  for (const [index, entry] of parsed.entries()) {
    const field = toEditable(entry);
    if (!field) return { ok: false, error: `الحقل ${index + 1}: عنصر غير صالح.` };
    if (!isType((entry as Record<string, unknown>).type)) {
      return { ok: false, error: `الحقل ${index + 1}: النوع غير مدعوم.` };
    }
    fields.push(field);
  }
  const errors = validateFields(fields);
  return errors.length ? { ok: false, error: errors[0]! } : { ok: true, fields };
}

/** Moves one field while keeping the rest of the order untouched. */
export function moveField(
  fields: readonly CustomField[],
  index: number,
  direction: -1 | 1,
): CustomField[] {
  const target = index + direction;
  if (index < 0 || target < 0 || index >= fields.length || target >= fields.length) {
    return [...fields];
  }
  const next = [...fields];
  const current = next[index]!;
  next[index] = next[target]!;
  next[target] = current;
  return next;
}
