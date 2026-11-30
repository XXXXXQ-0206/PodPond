import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/index.css';
import './styles/desktop.css';

if (window.podpondDesktop ?? window.superAiopsDesktop) document.documentElement.dataset.nativeTitlebar = 'true';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
