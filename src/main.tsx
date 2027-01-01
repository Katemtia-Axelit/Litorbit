import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { DesktopSurface } from './components/DesktopSurface';
import { parseSurfaceFromSearch } from './desktop-host';
import './App.css';

const surface =
  typeof window !== 'undefined' ? parseSurfaceFromSearch(window.location.search) : 'config';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {surface === 'config' ? <App /> : <DesktopSurface surface={surface} />}
  </StrictMode>,
);
