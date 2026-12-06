import './styles.css';
import { t } from './i18n';

// The page paints a splash straight away; the game (three.js, physics, the table) loads as
// separate chunks behind it, in parallel, and the splash fades once the first frame is ready.
const app = document.getElementById('app')!;
const splash = document.createElement('div');
splash.id = 'splash';
splash.innerHTML = `<div class="sp-ball"></div><div class="sp-text">${t('load.text')}</div>`;
document.body.appendChild(splash);

import('./game/Game')
  .then(async ({ Game }) => {
    const game = new Game(app);
    await game.ready;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        splash.classList.add('done');
        setTimeout(() => splash.remove(), 600);
      }),
    );
  })
  .catch((e) => {
    console.error(e);
    splash.querySelector('.sp-text')!.textContent = String(e);
  });
