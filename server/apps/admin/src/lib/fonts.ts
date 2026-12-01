import { brand } from './brand';
import { persianFamilies } from './brandStyle';
import type { RuntimeConfig } from './runtimeConfig';

/**
 * Loads the run-time Persian font when the deployment names one: a
 * stylesheet with its @font-face rules (the panel's CSP allows that origin)
 * and its family name, put first in `--font-persian`, before the brand's own
 * family (`fallback`) and the face bundled with the panel (Tahoma and the
 * system fonts follow from index.css). Without the setting the brand's
 * family, then the bundled face, apply (index.html). The font files are
 * fetched with CORS, so their host must send Access-Control-Allow-Origin
 * for the panel's origin.
 */
export function applyRuntimeFont(font: RuntimeConfig['persianFont'], doc: Document = document, fallback: string = brand.fonts.persian): void {
  if (!font) return;
  if (!doc.head.querySelector('link[data-runtime-font]')) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = font.cssUrl;
    link.referrerPolicy = 'no-referrer';
    link.dataset.runtimeFont = '';
    doc.head.appendChild(link);
  }
  doc.documentElement.style.setProperty('--font-persian', persianFamilies(font.family, fallback));
}
