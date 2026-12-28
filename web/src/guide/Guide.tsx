import { useEffect, useId, useMemo, useState } from 'react';
import { Button, Icon, Notice, SearchField } from '../ui/controls';
import { formatArabicCount, formatDate } from '../lib/formatters';
import { GUIDE_GROUPS, type GuideGroup, type GuideSection } from './content';
import { GUIDE_PATH } from './paths';
import { countSections, filterGuide, flattenSections, hasSection, searchGuide, type GuideViewer } from './filter';
import './guide.css';

export type GuideProps = GuideViewer & {
  role: string;
  branchName?: string | undefined;
  viewerName?: string | undefined;
};

function readHash(): string {
  return decodeURIComponent(location.hash.replace(/^#/, ''));
}

function sectionCountLabel(count: number) {
  return formatArabicCount(count, {
    zero: 'لا توجد أقسام إضافية',
    one: 'قسم واحد متاح',
    two: 'قسمان متاحان',
    few: '{count} أقسام متاحة',
    many: '{count} قسماً متاحاً',
    other: '{count} قسماً متاحاً',
  });
}

function resultCountLabel(count: number) {
  return formatArabicCount(count, {
    zero: 'لا توجد نتائج مطابقة',
    one: 'نتيجة واحدة',
    two: 'نتيجتان',
    few: '{count} نتائج',
    many: '{count} نتيجة',
    other: '{count} نتيجة',
  });
}

function goToSection(id: string) {
  const next = `${location.pathname}${location.search}#${id}`;
  if (location.hash !== `#${id}`) history.replaceState(history.state, '', next);
  document.getElementById(id)?.scrollIntoView({ block: 'start' });
}

function Toc({
  groups,
  activeId,
  onSelect,
}: {
  groups: GuideGroup[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <nav className="guide-toc" aria-label="فهرس الدليل">
      {groups.map((group) => (
        <section key={group.id} className="guide-toc-group">
          <h3>{group.title}</h3>
          <ol>
            {group.sections.map((section) => (
              <li key={section.id}>
                <a
                  href={`${GUIDE_PATH}#${section.id}`}
                  aria-current={section.id === activeId ? 'location' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    onSelect(section.id);
                  }}
                >
                  <Icon name={section.icon} />
                  {section.title}
                </a>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </nav>
  );
}

function SectionCard({ section, hidden }: { section: GuideSection; hidden?: boolean }) {
  return (
    <article className="guide-section panel" id={section.id} data-guide-section={section.id} hidden={hidden}>
      <header className="guide-section-head">
        <div>
          <span className="guide-section-icon" aria-hidden="true">
            <Icon name={section.icon} />
          </span>
          <div>
            <h2>{section.title}</h2>
            <p className="guide-summary">{section.summary}</p>
          </div>
        </div>
        {section.route ? (
          <a className="ui-button guide-go" href={section.route}>
            <Icon name="arrow" />
            الانتقال إلى الشاشة
          </a>
        ) : null}
      </header>
      {section.steps.length ? (
        <ol className="guide-steps">
          {section.steps.map((step, index) => (
            <li key={step.id}>
              <span className="guide-step-index" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {section.faqs.length ? (
        <div className="guide-faq">
          <h3>أسئلة شائعة</h3>
          <dl>
            {section.faqs.map((faq) => (
              <div key={faq.id}>
                <dt>{faq.question}</dt>
                <dd>{faq.answer}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </article>
  );
}

export function Guide({
  permissions,
  activeBranchId = null,
  role,
  branchName,
  viewerName,
}: GuideProps) {
  const searchId = useId();
  const viewer = useMemo<GuideViewer>(
    () => ({ permissions, activeBranchId }),
    [permissions, activeBranchId],
  );
  const permitted = useMemo(() => filterGuide(GUIDE_GROUPS, viewer), [viewer]);
  const total = countSections(permitted);
  const operational = flattenSections(permitted).some((section) => section.id !== 'start');
  const [query, setQuery] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [activeId, setActiveId] = useState(() => flattenSections(permitted)[0]?.id ?? 'start');
  const searched = useMemo(() => searchGuide(permitted, query), [permitted, query]);
  const searching = Boolean(query.trim());
  const matchIds = useMemo(() => new Set(flattenSections(searched.groups).map((section) => section.id)), [searched]);
  const tocGroups = searching ? searched.groups : permitted;
  const firstId = flattenSections(permitted)[0]?.id ?? 'start';

  useEffect(() => {
    const applyHash = () => {
      const requested = readHash();
      if (requested && !hasSection(permitted, requested)) {
        setBlocked(true);
        setActiveId(firstId);
        history.replaceState(history.state, '', `${location.pathname}${location.search}#${firstId}`);
        return;
      }
      if (requested && hasSection(permitted, requested)) {
        setBlocked(false);
        setActiveId(requested);
        return;
      }
      setBlocked(false);
      setActiveId(firstId);
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [permitted, firstId]);

  function selectSection(id: string) {
    setBlocked(false);
    setActiveId(id);
    goToSection(id);
  }

  const printDate = formatDate(new Date());
  const branchLabel = branchName?.trim() || (activeBranchId ? 'فرع نشط' : 'لم يُحدَّد فرع');

  return (
    <div className="user-guide" dir="rtl">
      <header className="guide-print-head">
        <strong>الصيدلية الحديثة</strong>
        <h1>دليل الاستخدام المخصّص</h1>
        <dl>
          <div>
            <dt>الفرع</dt>
            <dd>{branchLabel}</dd>
          </div>
          <div>
            <dt>الدور</dt>
            <dd>{role}</dd>
          </div>
          {viewerName ? (
            <div>
              <dt>المستخدم</dt>
              <dd>{viewerName}</dd>
            </div>
          ) : null}
          <div>
            <dt>تاريخ الطباعة</dt>
            <dd>
              <time dateTime={new Date().toISOString()}>{printDate}</time>
            </dd>
          </div>
        </dl>
      </header>
      <footer className="guide-print-foot">
        <small>الصيدلية الحديثة {'\u00B7'} {branchLabel} {'\u00B7'} دليل الاستخدام</small>
      </footer>

      <div className="guide-banner panel">
        <div>
          <p className="guide-kicker">دليل مخصّص لصلاحياتك الحالية</p>
          <h1>دليل الاستخدام</h1>
          <p className="guide-banner-meta">
            <span>{sectionCountLabel(total)}</span>
            <span>{branchLabel}</span>
            <span>{role}</span>
          </p>
        </div>
        <Button
          icon="print"
          className="guide-print-btn"
          onClick={() => {
            setQuery('');
            window.setTimeout(() => window.print(), 0);
          }}
        >
          طباعة دليلي (PDF)
        </Button>
      </div>

      {blocked ? (
        <Notice kind="empty">هذا القسم غير متاح لصلاحياتك الحالية. نعرض أول قسم متاح لك.</Notice>
      ) : null}
      {!activeBranchId ? (
        <Notice kind="empty">
          لم يُحدَّد فرع نشط بعد. اختر الفرع من «تبديل الفرع النشط» في قائمة الحساب لفتح الشاشات التشغيلية، ويظهر دليلك وفق صلاحيات ذلك الفرع.
        </Notice>
      ) : null}
      {activeBranchId && !operational ? (
        <Notice kind="empty">
          لا تتوفر شاشات تشغيلية لحسابك بعد. استخدم قسم البدء السريع أدناه، واطلب من مدير الصيدلية منحك الصلاحيات المناسبة إن كنت تحتاج شاشات إضافية.
        </Notice>
      ) : null}

      <div className="guide-toolbar">
        <SearchField
          label="بحث في دليلي"
          placeholder="ابحث في العناوين والخطوات والاختصارات والأسئلة الشائعة"
          value={query}
          onChange={setQuery}
        />
        {searching ? (
          <div className="guide-search-status" id={searchId}>
            <span>{resultCountLabel(searched.hits)}</span>
            <Button className="quiet" onClick={() => setQuery('')}>
              مسح البحث
            </Button>
          </div>
        ) : null}
      </div>

      <div className="guide-jump" hidden={searching && searched.hits === 0}>
        <label>
          الانتقال إلى قسم
          <select
            value={hasSection(tocGroups, activeId) ? activeId : flattenSections(tocGroups)[0]?.id ?? firstId}
            onChange={(event) => selectSection(event.target.value)}
            aria-label="أقسام الدليل المتاحة"
          >
            {tocGroups.map((group) => (
              <optgroup key={group.id} label={group.title}>
                {group.sections.map((section) => (
                  <option key={section.id} value={section.id}>
                    {section.title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      {searching && searched.hits === 0 ? (
        <Notice kind="empty">لا توجد نتائج مطابقة داخل الأقسام المسموحة لك.</Notice>
      ) : null}
      <div className="guide-layout" hidden={searching && searched.hits === 0}>
        <Toc groups={tocGroups} activeId={activeId} onSelect={selectSection} />
        <div className="guide-main">
          {permitted.map((group) => (
            <section key={group.id} className="guide-group" aria-label={group.title}>
              <h2 className="guide-group-title">{group.title}</h2>
              {group.sections.map((section) => (
                <SectionCard
                  key={section.id}
                  section={section}
                  hidden={searching && !matchIds.has(section.id)}
                />
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

export default Guide;
