import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles/global.css';
import './styles/shell.css';

createRoot(document.getElementById('root')!).render(<App />);
