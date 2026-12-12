import { icon, startWorkspace } from './platform-shell.js';
import { dashboard } from './platform-session.js';

startWorkspace((user, pages) => {
  document.querySelector('#greeting').textContent = user.display_name;
  document.querySelector('#today').textContent = new Intl.DateTimeFormat('ar-YE', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  }).format(new Date());

  const shortcuts = document.querySelector('#shortcuts');
  for (const page of pages) {
    if (page === dashboard) continue;
    const link = document.createElement('a');
    link.href = page.path;
    link.className = 'shortcut';
    const title = document.createElement('strong');
    title.textContent = page.label;
    const description = document.createElement('span');
    description.textContent = page.description || '';
    link.append(icon(page.icon), icon('arrow'), title, description);
    shortcuts.append(link);
  }
});
