// apps/web/src/main.jsx

/**
 * @file main.jsx
 * @description Browser entrypoint for the DispatchIQ React application.
 *
 * This module mounts the root React component into the page and loads the
 * global stylesheet used by the web dashboard.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.jsx';
import './styles/index.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('DispatchIQ root element was not found.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
