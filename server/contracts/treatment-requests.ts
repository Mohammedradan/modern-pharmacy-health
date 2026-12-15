/**
 * Treatment request stage machine for the pharmacy platform.
 *
 * `TreatmentRequestStage` is a strict discriminated union: every status binds
 * exactly the data that status requires on the wire (see
 * `server/src/platform/treatment-requests/service.js`), and `assertNever`
 * keeps `switch` statements exhaustive at compile time.
 *
 * Pure types plus dependency-free helpers: no external imports.
 */
import type { MinorUnits } from './sales.js';

export const TREATMENT_REQUEST_STATUSES = [
  'submitted',
  'under_review',
  'needs_info',
  'quoted',
  'approved',
  'converted_to_order',
  'rejected',
  'cancelled',
] as const;

export type TreatmentRequestStatus = (typeof TREATMENT_REQUEST_STATUSES)[number];

export const CLOSED_TREATMENT_REQUEST_STATUSES = ['rejected', 'cancelled'] as const;

export const TREATMENT_REQUEST_TYPES = [
  'medicine_name',
  'symptom_consultation',
  'prescription_image',
] as const;

export type TreatmentRequestType = (typeof TREATMENT_REQUEST_TYPES)[number];

export const TREATMENT_AGE_GROUPS = ['child', 'teen', 'adult', 'elderly'] as const;

export type TreatmentAgeGroup = (typeof TREATMENT_AGE_GROUPS)[number];

/** One priced line of a pharmacist quote (`treatment_request_items`). */
export interface TreatmentQuoteItem {
  id: string;
  lineNo: number;
  scale: number;
  productId: string;
  productUnitId: string;
  quantityNumerator: MinorUnits;
  quantityDenominator: MinorUnits;
  unitPriceMinor: MinorUnits;
  lineTotalMinor: MinorUnits;
  name: string;
  sku: string;
  requiresPrescription: boolean;
  isAlternative: boolean;
  dosageNote: string | null;
}

/**
 * The stage machine. Each variant carries only the data its status requires:
 * quoting stamps the quote header, rejection stores the reason, conversion
 * stores the created order id, and so on.
 */
export type TreatmentRequestStage =
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'submitted';
      createdAt: string;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'under_review';
      createdAt: string;
      reviewedBy: string | null;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'needs_info';
      createdAt: string;
      reviewedBy: string;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'quoted';
      createdAt: string;
      quotedAt: string;
      quotedBy: string;
      quotedTotalMinor: MinorUnits;
      currencyCode: string;
      quoteVersion: number;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'approved';
      createdAt: string;
      quotedTotalMinor: MinorUnits;
      currencyCode: string;
      quoteVersion: number;
      approvedAt: string;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'converted_to_order';
      createdAt: string;
      quotedTotalMinor: MinorUnits;
      currencyCode: string;
      quoteVersion: number;
      orderId: string;
      convertedAt: string;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'rejected';
      createdAt: string;
      rejectionReason: string;
    }
  | {
      id: string;
      branchId: string;
      customerId: string;
      requestType: TreatmentRequestType;
      status: 'cancelled';
      createdAt: string;
      cancelledAt: string;
    };

/**
 * Exhaustiveness check for `switch`/`if` chains over `TreatmentRequestStage`.
 * Passing a narrowed value proves every variant was handled.
 */
export function assertNever(value: never): never {
  throw new TypeError(`Unexpected treatment request stage: ${String(value)}`);
}
