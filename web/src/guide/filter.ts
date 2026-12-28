import type { GuideAccess, GuideGroup, GuideSection } from './content';

export type GuideViewer = {
  permissions: readonly string[];
  activeBranchId?: string | null | undefined;
};

export function allows(access: GuideAccess | undefined, viewer: GuideViewer): boolean {
  if (!access) return true;
  if (access.branchRequired && !viewer.activeBranchId) return false;
  const permissions = viewer.permissions;
  const has = (key: string) => permissions.includes(key);
  if (access.requiresAll?.length && !access.requiresAll.every(has)) return false;
  if (access.requiresAny?.length && !access.requiresAny.some(has)) return false;
  return true;
}

function filterSection(section: GuideSection, viewer: GuideViewer): GuideSection | null {
  if (!allows(section.access, viewer)) return null;
  return {
    ...section,
    steps: section.steps.filter((step) => allows(step.access, viewer)),
    faqs: section.faqs.filter((faq) => allows(faq.access, viewer)),
  };
}

/** Pure: returns the guide tree the viewer is allowed to see, search and print. */
export function filterGuide(groups: readonly GuideGroup[], viewer: GuideViewer): GuideGroup[] {
  return groups
    .map((group) => ({
      ...group,
      sections: group.sections.flatMap((section) => {
        const next = filterSection(section, viewer);
        return next ? [next] : [];
      }),
    }))
    .filter((group) => group.sections.length > 0);
}

export function flattenSections(groups: readonly GuideGroup[]): GuideSection[] {
  return groups.flatMap((group) => group.sections);
}

export function countSections(groups: readonly GuideGroup[]): number {
  return flattenSections(groups).length;
}

function sectionText(section: GuideSection): string {
  const parts = [section.title, section.summary];
  for (const step of section.steps) parts.push(step.title, step.body);
  for (const faq of section.faqs) parts.push(faq.question, faq.answer);
  return parts.join('\n');
}

export function searchGuide(
  groups: readonly GuideGroup[],
  query: string,
): { groups: GuideGroup[]; hits: number } {
  const needle = query.trim().toLocaleLowerCase('ar');
  if (!needle) return { groups: groups.map((group) => ({ ...group, sections: [...group.sections] })), hits: countSections(groups) };
  const next: GuideGroup[] = [];
  let hits = 0;
  for (const group of groups) {
    const sections = group.sections.filter((section) => sectionText(section).toLocaleLowerCase('ar').includes(needle));
    if (!sections.length) continue;
    next.push({ ...group, sections });
    hits += sections.length;
  }
  return { groups: next, hits };
}

export function hasSection(groups: readonly GuideGroup[], id: string): boolean {
  return groups.some((group) => group.sections.some((section) => section.id === id));
}
