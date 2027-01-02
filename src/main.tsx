import React from 'react';
import ReactDOM from 'react-dom/client';
import './fonts';
import App from './App';
import { TrayPopover } from './components/TrayPopover';
import './index.css';

const isTrayWindow = window.location.hash === '#tray';
if (isTrayWindow) {
  document.body.dataset.window = 'tray';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isTrayWindow ? <TrayPopover /> : <App />}
  </React.StrictMode>
);
