import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { Toasts } from './toast.jsx';
import AuthGate from './components/Auth.jsx';

createRoot(document.getElementById('root')).render(<><AuthGate /><Toasts /></>);
