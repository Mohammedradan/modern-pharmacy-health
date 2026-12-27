import { Button, Icon, Notice } from '../ui/controls';
import {
  blankField,
  fieldTypeLabel,
  fieldTypeOptions,
  moveField,
  type CustomField,
  type FieldType,
} from './field-schema';

/**
 * Visual design tool for the category registration fields: add, edit, delete
 * and reorder. The advanced JSON editor in the parent screen edits the same
 * state, so both views always describe one schema.
 */
export function FieldBuilder({
  fields,
  onChange,
  disabled = false,
}: {
  fields: CustomField[];
  onChange: (next: CustomField[]) => void;
  disabled?: boolean;
}) {
  const update = (index: number, patch: Partial<CustomField>) =>
    onChange(fields.map((field, position) => (position === index ? { ...field, ...patch } : field)));
  const remove = (index: number) => onChange(fields.filter((_, position) => position !== index));
  const named = (field: CustomField, index: number) => field.label.trim() || `الحقل ${index + 1}`;
  return (
    <section className="field-builder" aria-label="منشئ حقول التسجيل">
      <div className="field-builder-head">
        <div>
          <h3>حقول التسجيل</h3>
          <p>تُعرض هذه الحقول لمن يسجّل ضمن الفئة. أضف حقلًا وحرّكه بالأسهم لتحديد ترتيبه.</p>
        </div>
        <Button
          icon="plus"
          className="quiet"
          disabled={disabled}
          onClick={() => onChange([...fields, blankField(fields)])}
        >
          إضافة حقل
        </Button>
      </div>
      {fields.length ? (
        <ol className="field-builder-list">
          {fields.map((field, index) => {
            const name = named(field, index);
            return (
              <li className="field-builder-item" key={index}>
                <div className="field-builder-item-head">
                  <span className="field-builder-index" aria-hidden="true">{index + 1}</span>
                  <div className="field-builder-caption">
                    <strong>{field.label.trim() || 'حقل بلا اسم'}</strong>
                    <small>
                      <bdi dir="ltr">{field.key || '—'}</bdi> · {fieldTypeLabel(field.type)}
                      {field.required ? ' · إجباري' : ' · اختياري'}
                    </small>
                  </div>
                  <div className="field-builder-tools">
                    <Button
                      className="quiet field-builder-up"
                      icon="chevron"
                      aria-label={`تحريك ${name} لأعلى`}
                      title="تحريك لأعلى"
                      disabled={disabled || index === 0}
                      onClick={() => onChange(moveField(fields, index, -1))}
                    />
                    <Button
                      className="quiet field-builder-down"
                      icon="chevron"
                      aria-label={`تحريك ${name} لأسفل`}
                      title="تحريك لأسفل"
                      disabled={disabled || index === fields.length - 1}
                      onClick={() => onChange(moveField(fields, index, 1))}
                    />
                    <Button
                      className="quiet field-builder-remove"
                      icon="close"
                      aria-label={`حذف ${name}`}
                      title="حذف الحقل"
                      disabled={disabled}
                      onClick={() => remove(index)}
                    />
                  </div>
                </div>
                <div className="field-builder-grid">
                  <label>
                    اسم الحقل
                    <input
                      aria-label={`اسم الحقل ${index + 1}`}
                      value={field.label}
                      maxLength={64}
                      disabled={disabled}
                      onChange={(event) => update(index, { label: event.target.value })}
                    />
                  </label>
                  <label>
                    المفتاح
                    <input
                      aria-label={`مفتاح الحقل ${index + 1}`}
                      dir="ltr"
                      value={field.key}
                      maxLength={64}
                      spellCheck={false}
                      disabled={disabled}
                      onChange={(event) => update(index, { key: event.target.value.trim() })}
                    />
                  </label>
                  <label>
                    النوع
                    <select
                      aria-label={`نوع الحقل ${index + 1}`}
                      value={field.type}
                      disabled={disabled}
                      onChange={(event) =>
                        update(index, {
                          type: event.target.value as FieldType,
                          defaultValue: '',
                          ...(event.target.value === 'select' ? {} : { options: [] }),
                        })
                      }
                    >
                      {fieldTypeOptions.map((option) => (
                        <option value={option.value} key={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field-builder-check">
                    <input
                      type="checkbox"
                      aria-label={`حقل ${index + 1} إجباري`}
                      checked={field.required}
                      disabled={disabled}
                      onChange={(event) => update(index, { required: event.target.checked })}
                    />
                    <span>إجباري</span>
                  </label>
                  <label>
                    القيمة الافتراضية
                    {field.type === 'select' ? (
                      <select
                        aria-label={`القيمة الافتراضية ${index + 1}`}
                        value={field.defaultValue}
                        disabled={disabled}
                        onChange={(event) => update(index, { defaultValue: event.target.value })}
                      >
                        <option value="">بدون قيمة افتراضية</option>
                        {field.options.map((option) => (
                          <option value={option} key={option}>{option}</option>
                        ))}
                      </select>
                    ) : field.type === 'boolean' ? (
                      <select
                        aria-label={`القيمة الافتراضية ${index + 1}`}
                        value={field.defaultValue}
                        disabled={disabled}
                        onChange={(event) => update(index, { defaultValue: event.target.value })}
                      >
                        <option value="">بدون قيمة افتراضية</option>
                        <option value="true">نعم</option>
                        <option value="false">لا</option>
                      </select>
                    ) : (
                      <input
                        aria-label={`القيمة الافتراضية ${index + 1}`}
                        value={field.defaultValue}
                        maxLength={field.maxLength}
                        dir={field.type === 'date' ? 'ltr' : undefined}
                        inputMode={field.type === 'number' ? 'numeric' : undefined}
                        type={field.type === 'date' ? 'date' : 'text'}
                        disabled={disabled}
                        onChange={(event) => update(index, { defaultValue: event.target.value })}
                      />
                    )}
                  </label>
                  {field.type === 'select' && (
                    <fieldset className="field-builder-options">
                      <legend>الخيارات</legend>
                      {field.options.map((option, position) => (
                        <div className="field-builder-option" key={position}>
                          <input
                            aria-label={`الخيار ${position + 1} للحقل ${index + 1}`}
                            value={option}
                            maxLength={64}
                            disabled={disabled}
                            onChange={(event) =>
                              update(index, {
                                options: field.options.map((current, at) =>
                                  at === position ? event.target.value : current,
                                ),
                              })
                            }
                          />
                          <Button
                            className="quiet negative"
                            icon="close"
                            aria-label={`حذف الخيار ${position + 1} للحقل ${index + 1}`}
                            disabled={disabled}
                            onClick={() =>
                              update(index, {
                                options: field.options.filter((_, at) => at !== position),
                                ...(field.defaultValue === option || !option
                                  ? { defaultValue: '' }
                                  : {}),
                              })
                            }
                          />
                        </div>
                      ))}
                      <Button
                        className="quiet"
                        icon="plus"
                        disabled={disabled || field.options.length >= 40}
                        onClick={() => update(index, { options: [...field.options, ''] })}
                      >
                        إضافة خيار
                      </Button>
                    </fieldset>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <Notice kind="empty">لا توجد حقول إضافية بعد؛ أضف أول حقل عند الحاجة.</Notice>
      )}
      <small className="field-builder-hint">
        <Icon name="info" />
        تغيير مفتاح حقل قائم لا ينقل قيم التسجيلات السابقة إلى المفتاح الجديد.
      </small>
    </section>
  );
}
