import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { FinanceSession, rrhhPortal } from './app/FinanceSession';
import { receiveFinanceToken } from './shared/services/api/session-token';
import './app/styles.css';
import './app/lesgo-theme.css';

if (rrhhPortal) receiveFinanceToken();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FinanceSession><App /></FinanceSession>
  </StrictMode>,
);
