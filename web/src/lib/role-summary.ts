export type RoleSummary = { visible: string; remaining: number; title: string };

/** Compact role text for narrow headers without hiding the complete role list. */
export function summarizeRoles(role: string, visibleCount = 2): RoleSummary {
  const roles = role.split('،').map((item) => item.trim()).filter(Boolean);
  const visible = roles.slice(0, Math.max(1, visibleCount));
  return {
    visible: visible.join('، ') || role,
    remaining: Math.max(0, roles.length - visible.length),
    title: role,
  };
}
