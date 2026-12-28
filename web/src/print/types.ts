import type { ReactNode } from 'react';

export type PrintSize = 'a4-portrait' | 'a4-landscape' | 'thermal-80mm';

/** Fields that exist on pharmacy/branch records. Empty optionals are omitted on paper. */
export type PrintIdentity = {
  pharmacyName?: string | undefined;
  branchName: string;
  address?: string | undefined;
  phone?: string | undefined;
};

export type PrintMetaItem = {
  label: string;
  value: ReactNode;
};

export type PrintColumn = {
  header: string;
  align?: 'start' | 'end' | undefined;
  numeric?: boolean | undefined;
};

export type PrintSummaryRow = {
  label: string;
  value: ReactNode;
  total?: boolean | undefined;
};

export const DEFAULT_PHARMACY_NAME = 'الصيدلية الحديثة';
