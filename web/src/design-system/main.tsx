import { createRoot } from 'react-dom/client';
import '../style.css';
import '../ui/components.css';
import './showcase.css';
import { Showcase } from './showcase';

createRoot(document.getElementById('design-root')!).render(<Showcase />);
