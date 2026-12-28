import { formatCurrency } from '../lib/formatters';

export function printMoney(minor: string, scale: number, code: string) {
  return (
    <bdi dir="ltr">{formatCurrency(minor, scale, code)}</bdi>
  );
}
