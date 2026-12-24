import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { LoginGate } from './components/LoginGate';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <LoginGate>
        <App />
      </LoginGate>
    </AppErrorBoundary>
  </StrictMode>,
);
