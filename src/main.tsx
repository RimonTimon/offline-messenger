import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Node)) return false;
  const el = target instanceof HTMLElement ? target : target.parentElement;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest('input, textarea, [contenteditable="true"]'));
};

document.addEventListener('selectstart', (e) => {
  if (!isEditableTarget(e.target)) {
    e.preventDefault();
  }
});

document.addEventListener('copy', (e) => {
  if (!isEditableTarget(e.target)) {
    e.preventDefault();
  }
});

createRoot(document.getElementById('root')!).render(<App />);
