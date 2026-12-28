export function PrintSignatures({ labels }: { labels: string[] }) {
  if (!labels.length) return null;
  return (
    <div className="print-signs">
      {labels.map((label) => (
        <div key={label} className="print-sign">
          {label}
        </div>
      ))}
    </div>
  );
}
