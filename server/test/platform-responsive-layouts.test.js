import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const media = (source, width) => {
  const match = source.match(new RegExp('@media\\\\s*\\\\(max-width:\\\\s*' + width + 'px\\\\)\\\\s*\\\\{([\\\\s\\\\S]*?)\\\\n\\\\}'));
  return match?.[1] ?? '';
};

test('core pharmacy workspaces collapse their primary layouts at mobile breakpoints', () => {
  const inventory = media(css('inventory.css'), 760);
  assert.match(inventory, /\\.summary-grid\\s*\\{\\s*grid-template-columns:\\s*1fr/);
  assert.match(inventory, /\\.inventory-actions\\s*\\{\\s*grid-template-columns:\\s*1fr/);

  const operations = media(css('operations.css'), 760);
  assert.match(operations, /\\.orders-layout\\s*\\{\\s*grid-template-columns:\\s*1fr/);

  const purchasing = css('purchasing.css');
  assert.match(media(purchasing, 960), /grid-template-columns:\\s*repeat\\(2,/);
  assert.match(media(purchasing, 620), /grid-template-columns:\\s*1fr/);

  const support = media(css('support.css'), 760);
  assert.match(support, /\\.support-layout\\s*\\{\\s*grid-template-columns:\\s*1fr/);

  const courier = media(css('courier.css'), 680);
  assert.match(courier, /\\.assignment-list\\s*\\{\\s*grid-template-columns:\\s*1fr/);

  const receiving = media(css('receiving.css'), 760);
  assert.match(receiving, /\\.receiving-grid\\s*\\{\\s*grid-template-columns:\\s*1fr/);
});
