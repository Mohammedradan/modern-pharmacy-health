/**
 * Boot placeholder shared by the static document shell and every lazy route
 * boundary. It mirrors the login card box exactly (same width, radius and
 * minimum block size) so replacing it with the real screen produces no layout
 * shift while the route chunk is still downloading.
 *
 * It is also marked with `message`, the class every not-yet-ready screen uses.
 * Automation and assistive technology treat `.message` inside `#root` as "the
 * workspace is still loading", so keeping the marker on the placeholder stops a
 * half-booted document from being mistaken for a mounted route.
 */
export function BootScreen({ label = 'جارٍ تحميل التطبيق…' }: { label?: string }) {
  return (
    <div className="boot-screen message">
      <div className="boot-card">
        <p role="status">{label}</p>
      </div>
    </div>
  );
}
