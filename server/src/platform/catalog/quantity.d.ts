/**
 * Precise types for the untyped `quantity.js` catalog module.
 * The JavaScript implementation stays the single runtime source.
 */

export interface ConversionRatioInput {
  numerator: bigint | number | string;
  denominator: bigint | number | string;
}

export interface ConversionRatio {
  numerator: bigint;
  denominator: bigint;
}

export interface ConvertToBaseInput {
  quantityNumerator: bigint | number | string;
  /** Defaults to 1. Fractional entered quantities need `precisionPolicy: 'decimal'`. */
  quantityDenominator?: bigint | number | string | undefined;
  conversionNumerator: bigint | number | string;
  conversionDenominator: bigint | number | string;
  precisionPolicy?: 'integer' | 'decimal' | undefined;
}

export declare const SQLITE_MAX_INTEGER: bigint;

export declare function normalizeConversion(input: ConversionRatioInput): ConversionRatio;

/** Returns the exact base quantity; serialize it as a decimal string for JSON. */
export declare function convertToBase(input: ConvertToBaseInput): bigint;

export declare function normalizeLookupCode(value: string, name?: string): string;

export declare function normalizeSearchText(value: string, name?: string): string;
