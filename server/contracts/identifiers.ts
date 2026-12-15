/**
 * Branded identifier types for the pharmacy platform.
 *
 * The brand exists only in the type system: `asBranchId` and its siblings are
 * identity functions, so every builder costs nothing at runtime and JSON keeps
 * plain strings. Mixing up two string ids becomes a `tsc` error instead of a
 * silent data bug.
 *
 * This file is part of the pure shared contract layer: no imports, no
 * dependencies, no side effects.
 */

declare const brand: unique symbol;

/** A type that is assignable from `string` only through its own builder. */
export type Branded<TBrand extends string> = string & { readonly [brand]: TBrand };

export type BranchId = Branded<'BranchId'>;
export type BatchId = Branded<'BatchId'>;
export type ProductId = Branded<'ProductId'>;
export type OrderId = Branded<'OrderId'>;
export type CustomerId = Branded<'CustomerId'>;
export type NormalizedYemenPhone = Branded<'NormalizedYemenPhone'>;

const BRANCH_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Normalized Yemen mobile numbers: +967 followed by the 9 local digits. */
const YEMEN_PHONE = /^\+967(70|71|73|77|78)\d{7}$/;

function branded<TBrand extends string>(value: string, pattern: RegExp | null): Branded<TBrand> | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (pattern && !pattern.test(trimmed)) return null;
  return trimmed as Branded<TBrand>;
}

/** Type guards and safe builders. Each returns `null` instead of trusting bad input. */
export function isBranchId(value: string): value is BranchId {
  return branded<'BranchId'>(value, BRANCH_ID) !== null;
}

export function isBatchId(value: string): value is BatchId {
  return branded<'BatchId'>(value, BRANCH_ID) !== null;
}

export function isProductId(value: string): value is ProductId {
  return branded<'ProductId'>(value, BRANCH_ID) !== null;
}

export function isOrderId(value: string): value is OrderId {
  return branded<'OrderId'>(value, BRANCH_ID) !== null;
}

export function isCustomerId(value: string): value is CustomerId {
  return branded<'CustomerId'>(value, BRANCH_ID) !== null;
}

export function isNormalizedYemenPhone(value: string): value is NormalizedYemenPhone {
  return YEMEN_PHONE.test(value);
}

export function asBranchId(value: string): BranchId | null {
  return branded<'BranchId'>(value, BRANCH_ID);
}

export function asBatchId(value: string): BatchId | null {
  return branded<'BatchId'>(value, BRANCH_ID);
}

export function asProductId(value: string): ProductId | null {
  return branded<'ProductId'>(value, BRANCH_ID);
}

export function asOrderId(value: string): OrderId | null {
  return branded<'OrderId'>(value, BRANCH_ID);
}

export function asCustomerId(value: string): CustomerId | null {
  return branded<'CustomerId'>(value, BRANCH_ID);
}

/**
 * Brands a phone number that `normalizeYemeniPhone` already produced
 * (`+9677xxxxxxxx`). Returns `null` for anything else.
 */
export function asNormalizedYemenPhone(value: string): NormalizedYemenPhone | null {
  return branded<'NormalizedYemenPhone'>(value, YEMEN_PHONE);
}
