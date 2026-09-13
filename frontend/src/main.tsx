import { createRoot } from 'react-dom/client';
// Establish cascade-layer order before component styles register layers.
import './styles.css';
import App from './App';

createRoot(document.getElementById('root')!).render(<App />);
