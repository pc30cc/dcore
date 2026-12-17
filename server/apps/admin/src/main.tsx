import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initialLocale } from './i18n/defaultLocale';
import { I18nProvider } from './i18n/I18nProvider';
import { loadMessages } from './i18n/loaded';
import { applyRuntimeFont } from './lib/fonts';
import { runtimeConfig } from './lib/runtimeConfig';
import { watchStaleChunks } from './lib/staleChunks';
import { ThemeProvider } from './lib/theme';
import './index.css';

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

watchStaleChunks();

const config = runtimeConfig();
if (config.ok) applyRuntimeFont(config.config.persianFont);

function render(): void {
  createRoot(root!).render(
    <StrictMode>
      <ThemeProvider>
        <I18nProvider>
          <App />
        </I18nProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}

// The first paint waits for its language's strings (index.<locale>.html asks for that chunk early), so no key is ever shown.
// A failed load falls back to English, then renders anyway: the guard's own error card says what is wrong.
loadMessages(initialLocale())
  .catch(() => loadMessages('en'))
  .then(render, render);
