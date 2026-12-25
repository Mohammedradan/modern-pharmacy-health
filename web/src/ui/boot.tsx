/**
 * Boot placeholder shared by the static document shell and every lazy route
 * boundary. It mirrors the login card box exactly (same width, radius and
 * minimum block size) so replacing it with the real screen produces no layout
 * shift while the route chunk is still downloading.
 */
export function BootScreen({ label = 'جارٍ تحميل التطبيق…' }: { label?: string }) {
  return (
    <div className="boot-screen">
      <div className="boot-card">
        <p role="status">{label}</p>
      </div>
    </div>
  );
}
