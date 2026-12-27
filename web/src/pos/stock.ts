import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { api } from '../dashboard';
import { isNearExpiry } from '../lib/expiry';
import { formatNumber } from '../lib/formatters';
import { quantity, type Row } from './model';

const text = z.string(),
  digits = text.regex(/^\d+$/),
  batch = z.object({ batchNumber: text.nullable(), expiryDate: text.nullable(), availableBase: digits });
const availability = z.object({
  branchId: text,
  today: text,
  expiryAlertDays: z.int(),
  lowStockThreshold: z.int(),
  products: z.array(
    z.object({ productId: text, unitName: text, availableBase: digits, batches: z.array(batch) }),
  ),
});
type Reply = z.infer<typeof availability>;
export type Stock = Reply['products'][number] & Omit<Reply, 'branchId' | 'products'>;
export type StockMap = ReadonlyMap<string, Stock>;
export type Shortage = {
  productId: string;
  name: string;
  unitName: string;
  requested: bigint;
  available: bigint;
};

const PER_REQUEST = 60;
export async function readStock(branch: string, ids: string[]): Promise<StockMap> {
  const result = new Map<string, Stock>();
  for (let start = 0; start < ids.length; start += PER_REQUEST) {
    const { branchId, products, ...shared } = availability.parse(
      await api.request(
        '/sales/availability?productIds=' +
          encodeURIComponent(ids.slice(start, start + PER_REQUEST).join(',')),
      ),
    );
    if (branchId !== branch) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
    for (const product of products) result.set(product.productId, { ...product, ...shared });
  }
  return result;
}

/**
 * Availability is advisory: a failed read never blocks the till, because the
 * server checks stock again when the sale is posted.
 */
export function useStock(branch: string, enabled: boolean, ids: string[], version: unknown) {
  const [stock, show] = useState<StockMap>(new Map()),
    [failed, fail] = useState(false),
    turns = useRef({ last: 0, applied: new Map<string, number>() }),
    key = [...new Set(ids)].sort().join(',');
  const refresh = useCallback(
    async (wanted: string[]) => {
      if (!enabled || !wanted.length) return null;
      const turn = ++turns.current.last;
      try {
        const fresh = await readStock(branch, [...new Set(wanted)]);
        // An older reply must not overwrite a newer one for the same product.
        const { applied } = turns.current,
          newer = [...fresh].filter(([id]) => turn > (applied.get(id) ?? 0));
        for (const [id] of newer) applied.set(id, turn);
        show((known) => new Map([...known, ...newer]));
        fail(false);
        return fresh;
      } catch {
        fail(true);
        return null;
      }
    },
    [branch, enabled],
  );
  useEffect(() => {
    if (key) void refresh(key.split(','));
  }, [key, refresh, version]);
  return { stock, failed, refresh };
}

const ratio = (row: Row) =>
  row.toBase && { n: BigInt(row.toBase.numerator), d: BigInt(row.toBase.denominator) };
function entered(row: Row) {
  try {
    return BigInt(quantity(row.quantity));
  } catch {
    return 0n;
  }
}
/** Base units needed by the basket for one product, or null when a unit has no known ratio. */
export function demand(rows: Row[], productId: string) {
  let sum = 0n;
  for (const row of rows) {
    if (row.productId !== productId) continue;
    const r = ratio(row);
    if (!r) return null;
    sum += (entered(row) * r.n + r.d - 1n) / r.d;
  }
  return sum;
}
export const inUnit = (base: bigint, row: Row) => {
  const r = ratio(row);
  return r ? (base * r.d) / r.n : null;
};

/** Every product the basket asks for beyond what can be sold now. */
export function shortages(rows: Row[], stock: StockMap): Shortage[] {
  return [...new Set(rows.map((r) => r.productId))].flatMap((productId) => {
    const known = stock.get(productId),
      need = demand(rows, productId),
      own = rows.filter((r) => r.productId === productId),
      row = own[0];
    if (!known || !row || need === null || need <= BigInt(known.availableBase)) return [];
    const base = BigInt(known.availableBase);
    // One unit in the basket: speak in that unit. Mixed units: use the base unit.
    return [
      own.length === 1
        ? {
            productId,
            name: row.name,
            unitName: row.unitName,
            requested: entered(row),
            available: inUnit(base, row) ?? base,
          }
        : { productId, name: row.name, unitName: known.unitName, requested: need, available: base },
    ];
  });
}

/** Reduce the basket to what is available, in basket order; empty rows are removed. */
export function fit(rows: Row[], stock: StockMap): Row[] {
  const left = new Map([...stock].map(([id, s]) => [id, BigInt(s.availableBase)]));
  return rows.flatMap((row) => {
    const available = left.get(row.productId),
      r = ratio(row);
    if (available === undefined || !r) return [row];
    const most = (available * r.d) / r.n,
      wanted = entered(row),
      used = wanted < most ? wanted : most;
    left.set(row.productId, available - (used * r.n + r.d - 1n) / r.d);
    if (used === wanted) return [row];
    return used ? [{ ...row, quantity: String(used) }] : [];
  });
}

/** The batches a sale of `need` base units would take, earliest first. */
export function issued(stock: Stock, need: bigint) {
  let remaining = need;
  return stock.batches.filter((b) => {
    if (remaining <= 0n) return false;
    remaining -= BigInt(b.availableBase);
    return true;
  });
}

/**
 * Products in the basket whose current stock sits at or below the branch's low
 * stock threshold. The cashier sees the warning the moment the line appears.
 */
export type LowStock = {
  productId: string;
  name: string;
  /** The stock unit the available quantity is expressed in. */
  unitName: string;
  available: bigint;
  threshold: bigint;
};

export function lowStock(rows: Row[], stock: StockMap): LowStock[] {
  return [...new Set(rows.map((row) => row.productId))].flatMap((productId) => {
    const known = stock.get(productId),
      row = rows.find((candidate) => candidate.productId === productId);
    if (!known || !row) return [];
    const available = BigInt(known.availableBase),
      threshold = BigInt(known.lowStockThreshold);
    if (available > threshold) return [];
    return [{ productId, name: row.name, unitName: known.unitName, available, threshold }];
  });
}

/** A product whose FEFO batches fall inside the configured expiry window. */
export type Expiring = {
  productId: string;
  name: string;
  unitName: string;
  today: string;
  alertDays: number;
  batches: Stock['batches'];
};

/**
 * The batches this basket would actually issue that are close to expiry.
 * The cashier must acknowledge them before the draft is posted.
 */
export function nearExpiry(rows: Row[], stock: StockMap): Expiring[] {
  return [...new Set(rows.map((r) => r.productId))].flatMap((productId) => {
    const known = stock.get(productId),
      row = rows.find((r) => r.productId === productId);
    if (!known || !row) return [];
    const batches = issued(known, demand(rows, productId) ?? 0n).filter((b) =>
      isNearExpiry(b.expiryDate, known.today, known.expiryAlertDays),
    );
    return batches.length
      ? [
          {
            productId,
            name: row.name,
            unitName: known.unitName,
            today: known.today,
            alertDays: known.expiryAlertDays,
            batches,
          },
        ]
      : [];
  });
}
export const count = (value: bigint | string, unit: string) => formatNumber(BigInt(value)) + ' ' + unit;
