/**
 * The shared error policy: `isApiError` recognizes both thrown client errors
 * and structural API error payloads, while `getErrorMessage` passes through
 * authored Arabic text and falls back to a fixed Arabic message otherwise.
 */
import { describe, expect, it } from 'vitest';
import { PlatformApiError } from '../../server/public/platform-api.js';
import { getErrorMessage, isApiError, isRecord } from '../src/lib/errors';

describe('isApiError', () => {
  it('recognizes thrown platform client errors', () => {
    const err = new PlatformApiError('خطأ', 409, 'IDEMPOTENCY_CONFLICT');
    expect(isApiError(err)).toBe(true);
  });

  it('recognizes structural API error payloads', () => {
    expect(isApiError({ message: 'خطأ', status: 400, code: 'X' })).toBe(true);
  });

  it('rejects plain errors, partial shapes and non-objects', () => {
    expect(isApiError(new Error('boom'))).toBe(false);
    expect(isApiError({ message: 'boom' })).toBe(false);
    expect(isApiError({ status: 400, code: 'X' })).toBe(false);
    expect(isApiError({ message: 'boom', status: '400', code: 'X' })).toBe(false);
    expect(isApiError(null)).toBe(false);
    expect(isApiError(undefined)).toBe(false);
    expect(isApiError('خطأ')).toBe(false);
    expect(isApiError(500)).toBe(false);
  });
});

describe('getErrorMessage', () => {
  it('passes through authored Arabic messages as-is', () => {
    expect(getErrorMessage(new Error('الرمز المطلوب غير متوفر'), 'بديل')).toBe('الرمز المطلوب غير متوفر');
    expect(getErrorMessage({ message: 'انتهت الجلسة', status: 401, code: 'X' }, 'بديل')).toBe('انتهت الجلسة');
  });

  it('never leaks raw non-Arabic server content', () => {
    expect(getErrorMessage(new Error('SQLITE_CONSTRAINT: duplicate key'), 'رسالة ثابتة')).toBe(
      'رسالة ثابتة',
    );
    expect(getErrorMessage(new Error('ReferenceError: x is not defined'), 'رسالة ثابتة')).toBe(
      'رسالة ثابتة',
    );
    expect(getErrorMessage('nonsense', 'بديل')).toBe('بديل');
    expect(getErrorMessage(undefined, '')).toBe('');
  });
});

describe('isRecord', () => {
  it('narrows non-null objects and rejects primitives', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
    expect(isRecord(5)).toBe(false);
  });
});
