import { useState } from 'react';
import { Icon } from '../ui/controls';
import { formatCurrency, formatNumber } from '../lib/formatters';
import type { ReportsDashboard } from './reports-dashboard';

/**
 * Dependency-free SVG charts for the reports dashboard. The project carries
 * no chart library (see web/package.json), and these three series are small
 * enough that hand-rolled SVG keeps the bundle lean, follows the RTL layout
 * and theme tokens, and stays printable. Every figure comes from the caller
 * (the `/admin/reports-dashboard` payload); an empty series renders an
 * explicit empty state instead of a fabricated axis.
 */

type MoneyFormatter = (minor: string) => string;

function moneyFormatter(dashboard: ReportsDashboard): MoneyFormatter {
  return (minor) => formatCurrency(minor, dashboard.base.scale, dashboard.base.code);
}

/** Exact share of a minor-unit amount against the largest amount, as 0..1. */
function minorRatio(value: string, max: bigint): number {
  if (max <= 0n) return 0;
  let amount: bigint;
  try {
    amount = BigInt(value);
  } catch {
    return 0;
  }
  if (amount <= 0n) return 0;
  if (amount >= max) return 1;
  return Number((amount * 10000n) / max) / 10000;
}

function quantityRatio(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(1, value / max);
}

export function ReportsKpiStrip({ dashboard }: { dashboard: ReportsDashboard }) {
  const fmt = moneyFormatter(dashboard);
  const { kpis } = dashboard;
  const cards = [
    {
      label: 'إجمالي المبيعات',
      value: fmt(kpis.totalSalesMinor),
      hint: `${formatNumber(kpis.salesCount)} عملية مرحّلة`,
      icon: 'reports',
      tone: 'success',
    },
    {
      label: 'صافي الربح',
      value: fmt(kpis.netProfitMinor),
      hint: 'من تكلفة الصرف المسجّلة',
      icon: 'bank',
      tone: 'success',
    },
    {
      label: 'قيمة المخزون',
      value: fmt(kpis.inventoryValueMinor),
      hint: 'بالتكلفة الحالية',
      icon: 'inventory',
      tone: 'info',
    },
    {
      label: 'أصناف قريبة الصلاحية',
      value: formatNumber(kpis.nearExpiryCount),
      hint: `${formatNumber(kpis.nearExpiryBatchCount)} دفعة خلال مهلة التنبيه`,
      icon: 'calendar',
      tone: 'warning',
    },
    {
      label: 'تحت حدّ الطلب',
      value: formatNumber(kpis.lowStockCount),
      hint: 'أقل من حدّ المخزون المنخفض',
      icon: 'cart',
      tone: 'danger',
    },
  ] as const;
  return (
    <section className="reports-kpis" aria-label="مؤشرات الأداء الرئيسية">
      {cards.map((card) => (
        <article className="reports-stat reports-kpi" key={card.label} data-tone={card.tone}>
          <span className="reports-kpi-label">
            <Icon name={card.icon} />
            {card.label}
          </span>
          <strong>
            <bdi dir="ltr">{card.value}</bdi>
          </strong>
          <small>{card.hint}</small>
        </article>
      ))}
    </section>
  );
}

const TREND_W = 720;
const TREND_H = 240;
const TREND_PAD_X = 28;
const TREND_PAD_T = 18;
const TREND_PAD_B = 34;

export function SalesTrendChart({ dashboard }: { dashboard: ReportsDashboard }) {
  const [active, setActive] = useState<number | null>(null);
  const fmt = moneyFormatter(dashboard);
  const points = dashboard.salesTrend;
  if (!points.length) {
    return <p className="reports-chart-empty">لا توجد مبيعات مرحّلة في الفترة المختارة لعرض مسار المبيعات.</p>;
  }
  let max = 0n;
  for (const point of points) {
    const value = BigInt(point.netMinor);
    if (value > max) max = value;
  }
  const innerW = TREND_W - TREND_PAD_X * 2;
  const innerH = TREND_H - TREND_PAD_T - TREND_PAD_B;
  const coords = points.map((point, index) => {
    const x = points.length === 1
      ? TREND_W / 2
      : TREND_PAD_X + (1 - index / (points.length - 1)) * innerW;
    const y = TREND_PAD_T + (1 - minorRatio(point.netMinor, max)) * innerH;
    return { x, y, point };
  });
  const line = coords.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} ${coords[coords.length - 1]?.x.toFixed(1)},${TREND_H - TREND_PAD_B} ${coords[0]?.x.toFixed(1)},${TREND_H - TREND_PAD_B}`;
  const current = active !== null ? coords[active] : undefined;
  const first = points[0];
  const last = points[points.length - 1];
  return (
    <div className="reports-chart">
      <svg
        className="reports-chart-svg"
        viewBox={`0 0 ${TREND_W} ${TREND_H}`}
        role="img"
        aria-label={`مسار المبيعات اليومية: ${points.length} يوماً، الأعلى ${fmt(max.toString())}`}
        preserveAspectRatio="none"
      >
        {[0.25, 0.5, 0.75, 1].map((fraction) => {
          const y = TREND_PAD_T + (1 - fraction) * innerH;
          return <line key={fraction} className="reports-chart-grid" strokeWidth={1} x1={TREND_PAD_X} x2={TREND_W - TREND_PAD_X} y1={y} y2={y} />;
        })}
        <polygon className="reports-chart-area" points={area} />
        <polyline className="reports-chart-line" strokeWidth={2.5} points={line} />
        {coords.map(({ x, y, point }, index) => (
          <circle
            key={point.day}
            className="reports-chart-point"
            strokeWidth={2}
            cx={x}
            cy={y}
            r={active === index ? 6 : 4}
            tabIndex={0}
            onMouseEnter={() => setActive(index)}
            onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(index)}
            onBlur={() => setActive(null)}
          >
            <title>{`${point.day} · ${fmt(point.netMinor)}`}</title>
          </circle>
        ))}
        <text className="reports-chart-axis" x={TREND_W - TREND_PAD_X} y={TREND_H - 8} textAnchor="end">{first?.day}</text>
        <text className="reports-chart-axis" x={TREND_PAD_X} y={TREND_H - 8} textAnchor="start">{last?.day}</text>
      </svg>
      <p className="reports-chart-readout" aria-live="polite">
        {current
          ? `${current.point.day} · ${fmt(current.point.netMinor)} · ${formatNumber(current.point.count)} عملية`
          : `الأعلى خلال الفترة: ${fmt(max.toString())}`}
      </p>
    </div>
  );
}

export function TopMovingChart({ dashboard }: { dashboard: ReportsDashboard }) {
  const fmt = moneyFormatter(dashboard);
  const { topProducts, leastMoving } = dashboard;
  if (!topProducts.length && !leastMoving.length) {
    return <p className="reports-chart-empty">لا توجد أصناف لها حركة أو مخزون راكد في الفترة المختارة.</p>;
  }
  const topMax = Math.max(0, ...topProducts.map((row) => row.quantity));
  const leastMax = Math.max(0, ...leastMoving.map((row) => row.quantity));
  return (
    <div className="reports-chart reports-bars">
      {topProducts.length > 0 && (
        <div>
          <h4>الأكثر مبيعاً · أول 10</h4>
          <ul className="reports-bar-list">
            {topProducts.map((row) => (
              <li key={row.sku + row.name} title={`${row.name} · ${fmt(row.valueMinor)}`}>
                <span className="reports-bar-name">{row.name}</span>
                <span className="reports-bar-track" aria-hidden="true">
                  <span style={{ inlineSize: `${quantityRatio(row.quantity, topMax) * 100}%` }} />
                </span>
                <bdi dir="ltr">{formatNumber(row.quantity)}</bdi>
              </li>
            ))}
          </ul>
        </div>
      )}
      {leastMoving.length > 0 && (
        <div>
          <h4>الأقل حركة / الراكدة · لها مخزون ولم تُبع في الفترة</h4>
          <ul className="reports-bar-list" data-tone="warning">
            {leastMoving.map((row) => (
              <li key={row.sku + row.name} title={`${row.name} · المخزون ${formatNumber(row.quantity)}`}>
                <span className="reports-bar-name">{row.name}</span>
                <span className="reports-bar-track" aria-hidden="true">
                  <span style={{ inlineSize: `${quantityRatio(row.quantity, leastMax) * 100}%` }} />
                </span>
                <bdi dir="ltr">{formatNumber(row.quantity)}</bdi>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function CategoryDonutChart({ dashboard }: { dashboard: ReportsDashboard }) {
  const [active, setActive] = useState<number | null>(null);
  const fmt = moneyFormatter(dashboard);
  const rows = dashboard.salesByCategory.filter((row) => BigInt(row.totalMinor) > 0n);
  if (!rows.length) {
    return <p className="reports-chart-empty">لا توجد مبيعات مصنّفة في الفترة المختارة لعرض التوزيع.</p>;
  }
  const total = rows.reduce((sum, row) => sum + BigInt(row.totalMinor), 0n);
  const radius = 70;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const segments = rows.map((row, index) => {
    const share = total > 0n ? Number((BigInt(row.totalMinor) * 10000n) / total) / 10000 : 0;
    const length = share * circumference;
    const segment = { row, index, share, length, offset };
    offset += length;
    return segment;
  });
  return (
    <div className="reports-chart reports-donut">
      <svg className="reports-donut-svg" viewBox="0 0 220 220" role="img" aria-label="توزيع المبيعات حسب التصنيف">
        <circle className="reports-donut-track" strokeWidth={26} cx="110" cy="110" r={radius} />
        {segments.map(({ row, index, length, offset: segOffset }) => (
          <circle
            key={row.categoryId ?? row.category}
            className={`reports-donut-seg reports-cat-${(index % 8) + 1}`}
            strokeWidth={26}
            cx="110"
            cy="110"
            r={radius}
            strokeDasharray={`${Math.max(0, length - 2)} ${circumference}`}
            strokeDashoffset={-segOffset}
            transform="rotate(-90 110 110)"
            tabIndex={0}
            onMouseEnter={() => setActive(index)}
            onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(index)}
            onBlur={() => setActive(null)}
          >
            <title>{`${row.category} · ${fmt(row.totalMinor)}`}</title>
          </circle>
        ))}
        <text className="reports-donut-total" x="110" y="106" textAnchor="middle">
          {active !== null && rows[active] ? fmt(rows[active].totalMinor) : fmt(total.toString())}
        </text>
        <text className="reports-donut-caption" x="110" y="128" textAnchor="middle">
          {active !== null && rows[active] ? rows[active].category : 'إجمالي المبيعات'}
        </text>
      </svg>
      <ul className="reports-donut-legend">
        {segments.map(({ row, index, share }) => (
          <li
            key={row.categoryId ?? row.category}
            className={active === index ? 'is-active' : undefined}
            onMouseEnter={() => setActive(index)}
            onMouseLeave={() => setActive(null)}
          >
            <span className={`reports-cat-swatch reports-cat-${(index % 8) + 1}`} aria-hidden="true" />
            <span>{row.category}</span>
            <bdi dir="ltr">{`${(share * 100).toFixed(1)}٪`}</bdi>
            <bdi dir="ltr">{fmt(row.totalMinor)}</bdi>
          </li>
        ))}
      </ul>
    </div>
  );
}
