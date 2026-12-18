import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const styleRoots = [
  {
    prefix: 'server/public',
    directory: fileURLToPath(new URL('../public/', import.meta.url))
  },
  {
    prefix: 'web/src',
    directory: fileURLToPath(new URL('../../web/src/', import.meta.url))
  }
];

// Existing exceptions are frozen by file + property + value. Counts allow the
// old declarations to be removed, but any new occurrence requires an explicit
// review and a reason before the baseline can be updated.
const PHYSICAL_DECLARATION_ALLOWLIST = {
  'server/public/admin-shell.css': ['left: 0', 'right: 0'],
  'server/public/care.css': ['left: -5px', 'left: 18%'],
  'server/public/catalog-browser.css': ['text-align: right', 'text-align: right'],
  'server/public/design.css': ['text-align: right'],
  'server/public/entity-portal.css': ['text-align: right'],
  'server/public/inventory.css': ['text-align: right'],
  'server/public/platform-shell.css': ['right: 0', 'left: auto'],
  'server/public/purchasing.css': ['text-align: right'],
  'server/public/storefront.css': [
    'text-align: left',
    'border-right: 4px solid #d5a34b',
    'border-right-color: #b48a3e'
  ],
  'server/public/treatment-review.css': ['text-align: right'],
  'web/src/access/access.css': ['padding-left: 48px', 'text-align: right', 'left: 1px'],
  'web/src/catalog/catalog.css': ['text-align: right', 'text-align: left'],
  'web/src/inventory/inventory.css': ['text-align: right'],
  'web/src/pos/pos.css': ['margin-right: auto'],
  'web/src/store/store.css': [
    'text-align: right',
    'text-align: right',
    'left: 50%',
    'margin-right: 4px'
  ],
  'web/src/style.css': ['text-align: right'],
};

const DECLARATION_PATTERN =
  /(?:^|[;{])\s*(left|right|inset-left|inset-right|margin-left|margin-right|padding-left|padding-right|border-left(?:-[\w-]+)?|border-right(?:-[\w-]+)?|scroll-margin-left|scroll-margin-right|scroll-padding-left|scroll-padding-right|float|clear|text-align)\s*:\s*([^;{}]+)/gi;

function cssFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...cssFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.css')) files.push(path);
  }
  return files;
}

function physicalDeclarations(source) {
  // Ignore comments so examples and documentation do not become CSS findings.
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(DECLARATION_PATTERN)]
    .map(([, property, rawValue]) => ({
      property: property.toLowerCase(),
      value: rawValue.trim().replace(/\s+/g, ' ').toLowerCase()
    }))
    .filter(({property, value}) => {
      if (property === 'text-align' || property === 'float' || property === 'clear') {
        return /^(left|right)(?:\s|$)/.test(value);
      }
      return true;
    })
    .map(({property, value}) => property + ': ' + value);
}

test('CSS adds no new physical-direction declarations in platform or React styles', () => {
  const observed = new Map();
  const scannedFiles = [];

  for (const root of styleRoots) {
    for (const path of cssFiles(root.directory)) {
      const repositoryPath = relative(repositoryRoot, path).split(sep).join('/');
      assert.ok(repositoryPath.startsWith(root.prefix + '/'), repositoryPath);
      scannedFiles.push(repositoryPath);

      const source = readFileSync(path, 'utf8');
      for (const declaration of physicalDeclarations(source)) {
        const key = repositoryPath + '::' + declaration;
        observed.set(key, (observed.get(key) ?? 0) + 1);
      }
    }
  }

  assert.ok(scannedFiles.includes('server/public/design.css'));
  assert.ok(scannedFiles.includes('web/src/style.css'));

  const allowed = new Map();
  for (const [path, declarations] of Object.entries(PHYSICAL_DECLARATION_ALLOWLIST)) {
    for (const declaration of declarations) {
      const key = path + '::' + declaration;
      allowed.set(key, (allowed.get(key) ?? 0) + 1);
    }
  }

  const violations = [];
  for (const [key, count] of observed) {
    const permitted = allowed.get(key) ?? 0;
    if (count > permitted) {
      violations.push(key + ' (found ' + count + ', allowed ' + permitted + ')');
    }
  }

  assert.deepEqual(
    violations,
    [],
    'Use logical CSS properties for new styles. Review the existing exception and add a documented allowlist entry only when physical direction is intentional.'
  );
});

test('React account header uses logical inline alignment', () => {
  const accountStyles = readFileSync(new URL('../../web/src/account.css', import.meta.url), 'utf8');
  assert.match(
    accountStyles,
    /header \.account\s*\{[^}]*padding-inline-end:\s*0;[^}]*text-align:\s*start;/s
  );
  assert.match(
    accountStyles,
    /\.workspace-dialog \.identity,[\s\S]*?text-align:\s*start;/s
  );
});

test('React mobile table labels use logical spacing', () => {
  const componentStyles = readFileSync(new URL('../../web/src/ui/components.css', import.meta.url), 'utf8');
  assert.match(
    componentStyles,
    /\.ui-table td:first-child \.cell-label\s*\{[^}]*margin-inline-end:\s*8px;/s
  );
});

test('React shell and prescription badge use logical inline positioning', () => {
  const shellStyles = readFileSync(new URL('../../web/src/style.css', import.meta.url), 'utf8');
  const storeStyles = readFileSync(new URL('../../web/src/store/store.css', import.meta.url), 'utf8');
  assert.match(shellStyles, /header,\s*main\s*\{\s*margin-inline-start:\s*var\(--rail\);/);
  assert.match(storeStyles, /\.shop-rx\s*\{[^}]*inset-inline-start:\s*9px;/s);
});

test('React shell separators and first table cell use logical start edges', () => {
  const shellStyles = readFileSync(new URL('../../web/src/style.css', import.meta.url), 'utf8');
  assert.match(shellStyles, /\.account\s*\{\s*padding-inline-start:\s*20px;\s*border-inline-start:\s*1px solid var\(--line\);/);
  assert.match(shellStyles, /\.tasks a \+ a\s*\{\s*border-inline-start:\s*1px solid var\(--line\);/);
  assert.match(shellStyles, /tr > :first-child\s*\{\s*padding-inline-start:\s*20px;/);
  assert.match(shellStyles, /\.totals strong\s*\{[^}]*margin-inline-start:\s*5px;/s);
  assert.match(shellStyles, /\.drawer > button\s*\{[^}]*inset-inline-end:\s*0;/s);
  assert.match(shellStyles, /@media \(max-width: 740px\)[\s\S]*?\.account\s*\{\s*padding:\s*0;\s*border:\s*none;/);
  assert.match(shellStyles, /\.staff-navigation \.nav-group-links\s*\{[^}]*border-inline-start:\s*1px solid var\(--rail-line\);[^}]*margin-inline-start:\s*var\(--s3\);/s);
});

test('React dashboard uses logical search and text alignment', () => {
  const shellStyles = readFileSync(new URL('../../web/src/style.css', import.meta.url), 'utf8');
  assert.match(shellStyles, /\.search\s*\{[^}]*margin-inline-end:\s*auto;/s);
  assert.match(shellStyles, /^table\s*\{[^}]*text-align:\s*start;/m);
  assert.match(shellStyles, /\.staff-navigation \.nav-group-toggle\s*\{[^}]*text-align:\s*start;/s);
  assert.match(shellStyles, /\.metrics strong\s*\{[^}]*direction:\s*ltr;[^}]*text-align:\s*right;/s);
});
