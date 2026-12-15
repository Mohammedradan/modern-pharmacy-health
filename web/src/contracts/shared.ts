/**
 * Shared building blocks for the bound Zod schemas.
 *
 * `Expect<Equals<z.infer<typeof schema>, Contract>>` makes `tsc` fail on ANY
 * field drift between a schema and its server contract: missing fields, extra
 * fields, widened or narrowed types, and `| undefined` optionality mismatches.
 */
import { z } from 'zod';
import type { MinorUnits } from '../../../server/contracts/sales.js';

/** Structural type identity. Unlike assignability, it rejects extra/missing fields. */
export type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails to compile unless the wrapped type is `true`. */
export type Expect<T extends true> = T;

/** Exact integer amounts and quantities serialized as strings (`1250`). */
export const minorUnits = z.templateLiteral([z.bigint()]);
type _minorUnits = Expect<Equals<z.infer<typeof minorUnits>, MinorUnits>>;

/** Digit strings for exact non-negative quantities (`1`, `250`, never `1.5`). */
export const digits = z.string().regex(/^\d+$/);
