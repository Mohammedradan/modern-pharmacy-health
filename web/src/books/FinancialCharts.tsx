import { useState } from 'react';
import { Icon } from '../ui/controls';
import type { FinancialSummary } from './model';

/**
 * Dependency-free SVG/bar charts for the accounting summary. Amounts arrive
 * as exact base-currency minor strings from the financial-summary payload;
 * shares are computed with BigInt so a large ledger never loses precision.
 */

type MoneyFormatter = (minor: string) => string;

function absBigInt(value: string): bigint {
  const parsed = BigInt(value);
  return parsed < 0n ? -parsed : parsed;
}

function shareOf(value: string, max: bigint): number {
  if (max <= 0n) return 0;
  const amount = absBigInt(value);
  if (amount >= max) return 1;
  return Number((amount * 10000n) / max) / 10000;
}

export function FinancialKpis({ summary, fmt }: { summary: FinancialSummary; fmt: MoneyFormatter }) {
  const cards = [
    { label: 'إجمالي الأصول', value: fmt(summary.totalAssetsMinor), icon: 'bank' },
    { label: 'إجمالي الخصوم', value: fmt(summary.totalLiabilitiesMinor), icon: 'clipboard' },
    {
      label: 'النقدية المتاحة (البنك + الصندوق)',
      value: fmt(summary.cashAvailableMinor),
      icon: 'reports',
      hint: `الصندوق ${fmt(summary.cashOnHandMinor)} · البنك ${fmt(summary.bankClearingMinor)}`,
    },
    { label: 'صافي الموقف المالي', value: fmt(summary.netFinancialPositionMinor), icon: 'orders' },
  ] as const;
  return (
    <section aria-label="الملخص المالي">
      <div className="books-stats books-fin-stats">
        {cards.map((card) => (
          <div className="panel" key={card.label}>
            <span>{card.label}</span>
            <strong>
              <bdi dir="ltr" className="tabular-nums">{card.value}</bdi>
            </strong>
            {'hint' in card && card.hint ? <small>{card.hint}</small> : null}
            <Icon name={card.icon} />
          </div>
        ))}
      </div>
      <p className="books-fin-asof">أرصدة تراكمية كما في نهاية الفترة ({summary.toDate})</p>
    </section>
  );
}

function HorizontalBars({
  rows,
  emptyText,
  tone,
}: {
  rows: { key: string; label: string; valueMinor: string; title?: string }[];
  emptyText: string;
  tone?: 'warning';
}) {
  if (!rows.length) return <p className="books-chart-empty">{emptyText}</p>;
  let max = 0n;
  for (const row of rows) {
    const value = absBigInt(row.valueMinor);
    if (value > max) max = value;
  }
  return (
    <ul className="books-fin-bars" data-tone={tone} aria-label={emptyText}>
      {rows.map((row) => (
        <li key={row.key} title={row.title ?? row.label}>
          <span className="books-fin-bar-name">{row.label}</span>
          <span className="books-fin-bar-track" aria-hidden="true">
            <span style={{ inlineSize: `${shareOf(row.valueMinor, max) * 100}%` }} />
          </span>
          <bdi dir="ltr">{row.title ?? ''}</bdi>
        </li>
      ))}
    </ul>
  );
}

export function AssetStructureChart({ summary, fmt }: { summary: FinancialSummary; fmt: MoneyFormatter }) {
  return (
    <HorizontalBars
      emptyText="لا توجد أرصدة أصول مسجّلة حتى نهاية الفترة."
      rows={summary.assetStructure.map((row) => ({
        key: row.accountId,
        label: `${row.code} · ${row.name}`,
        valueMinor: row.balanceMinor,
        title: fmt(row.balanceMinor),
      }))}
    />
  );
}

export function SupplierObligationsChart({ summary, fmt }: { summary: FinancialSummary; fmt: MoneyFormatter }) {
  if (!summary.supplierObligations.length) {
    return <p className="books-chart-empty">لا توجد التزامات موردين مفتوحة حتى نهاية الفترة.</p>;
  }
  return (
    <>
      <p className="books-fin-total">
        إجمالي المستحق للموردين: <bdi dir="ltr">{fmt(summary.supplierObligationsTotalMinor)}</bdi>
      </p>
      <HorizontalBars
        tone="warning"
        emptyText="لا توجد التزامات موردين مفتوحة حتى نهاية الفترة."
        rows={summary.supplierObligations.map((row) => ({
          key: row.supplierId,
          label: `${row.code} · ${row.name}`,
          valueMinor: row.balanceMinor,
          title: fmt(row.balanceMinor),
        }))}
      />
    </>
  );
}

export type CashFlowBucket = { label: string; inflowMinor: string; outflowMinor: string };

/** Collapse a long daily series into at most `maxBuckets` chronological buckets. */
export function bucketCashFlow(
  series: FinancialSummary['cashFlow']['series'],
  maxBuckets = 30,
): CashFlowBucket[] {
  if (series.length <= maxBuckets) {
    return series.map((row) => ({ label: row.day, inflowMinor: row.inflowMinor, outflowMinor: row.outflowMinor }));
  }
  const buckets: CashFlowBucket[] = [];
  const chunk = Math.ceil(series.length / maxBuckets);
  for (let start = 0; start < series.length; start += chunk) {
    const slice = series.slice(start, start + chunk);
    let inflow = 0n;
    let outflow = 0n;
    for (const row of slice) {
      inflow += BigInt(row.inflowMinor);
      outflow += BigInt(row.outflowMinor);
    }
    buckets.push({
      label: slice[0]?.day ?? '',
      inflowMinor: inflow.toString(),
      outflowMinor: outflow.toString(),
    });
  }
  return buckets;
}

const FLOW_W = 720;
const FLOW_H = 220;
const FLOW_PAD_B = 30;
const FLOW_PAD_T = 14;

export function CashFlowChart({ summary, fmt }: { summary: FinancialSummary; fmt: MoneyFormatter }) {
  const [active, setActive] = useState<number | null>(null);
  const buckets = bucketCashFlow(summary.cashFlow.series);
  if (!buckets.length) {
    return <p className="books-chart-empty">لا توجد حركة نقدية داخل الصندوق أو البنك في الفترة المختارة.</p>;
  }
  let max = 0n;
  for (const bucket of buckets) {
    const inflow = BigInt(bucket.inflowMinor);
    const outflow = BigInt(bucket.outflowMinor);
    if (inflow > max) max = inflow;
    if (outflow > max) max = outflow;
  }
  const innerH = FLOW_H - FLOW_PAD_T - FLOW_PAD_B;
  const slot = FLOW_W / buckets.length;
  const barW = Math.max(3, Math.min(18, slot * 0.32));
  const current = active !== null ? buckets[active] : undefined;
  return (
    <div className="books-fin-flow">
      <p className="books-fin-total">
        الداخل <bdi dir="ltr">{fmt(summary.cashFlow.inflowMinor)}</bdi> · الخارج{' '}
        <bdi dir="ltr">{fmt(summary.cashFlow.outflowMinor)}</bdi> · الصافي{' '}
        <bdi dir="ltr">{fmt(summary.cashFlow.netMinor)}</bdi>
      </p>
      <svg
        className="books-fin-flow-svg"
        viewBox={`0 0 ${FLOW_W} ${FLOW_H}`}
        role="img"
        aria-label={`التدفق النقدي: داخل ${fmt(summary.cashFlow.inflowMinor)} مقابل خارج ${fmt(summary.cashFlow.outflowMinor)}`}
        preserveAspectRatio="none"
      >
        <line className="books-fin-flow-axis" strokeWidth={1} x1="0" x2={FLOW_W} y1={FLOW_H - FLOW_PAD_B} y2={FLOW_H - FLOW_PAD_B} />
        {buckets.map((bucket, index) => {
          // RTL: the earliest bucket sits at the right edge.
          const rightEdge = FLOW_W - index * slot;
          const inflowH = shareOf(bucket.inflowMinor, max) * innerH;
          const outflowH = shareOf(bucket.outflowMinor, max) * innerH;
          return (
            <g key={bucket.label + index}>
              <rect
                className="books-fin-flow-in"
                x={rightEdge - barW * 2 - 2}
                y={FLOW_H - FLOW_PAD_B - inflowH}
                width={barW}
                height={inflowH}
                tabIndex={0}
                onMouseEnter={() => setActive(index)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              >
                <title>{`${bucket.label} · داخل ${fmt(bucket.inflowMinor)}`}</title>
              </rect>
              <rect
                className="books-fin-flow-out"
                x={rightEdge - barW}
                y={FLOW_H - FLOW_PAD_B - outflowH}
                width={barW}
                height={outflowH}
                tabIndex={0}
                onMouseEnter={() => setActive(index)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              >
                <title>{`${bucket.label} · خارج ${fmt(bucket.outflowMinor)}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
      <p className="books-fin-flow-legend">
        <span><span className="books-fin-swatch in" aria-hidden="true" /> داخل</span>
        <span><span className="books-fin-swatch out" aria-hidden="true" /> خارج</span>
        <span aria-live="polite">
          {current ? `${current.label} · داخل ${fmt(current.inflowMinor)} · خارج ${fmt(current.outflowMinor)}` : ''}
        </span>
      </p>
    </div>
  );
}
