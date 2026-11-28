// Puts the saved look on the page before it is drawn, so a page never flashes the defaults first:
// the colour theme (Settings), the sidebar's width, and whether the sidebar is hidden for a bar on top.
// A plain script (not a module) in <head>, so it runs before anything is painted.
// The themes are in theme.css; app/js/motion.js (setTheme) and app/js/shell.js change these values.
(function () {
  var INK = { night: '#060807', lamplight: '#0b0c22', aurora: '#0a0920', lagoon: '#06131a', rose: '#150b1e' };
  var root = document.documentElement;
  var get = function (key) { try { return localStorage.getItem(key); } catch (e) { return null; } };
  var set = function (key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } };
  var theme = get('studymate.theme') || 'night';
  // 21 November: the new night design became the default. Everyone sees it once; Settings still
  // has the earlier themes, and a theme chosen after this sticks.
  if (get('studymate.look') !== '2') { theme = 'night'; set('studymate.theme', theme); set('studymate.look', '2'); }
  if (!INK[theme]) theme = 'night';
  root.setAttribute('data-theme', theme);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', INK[theme]);
  var width = Number(get('studymate.sidebar'));
  if (width >= 220 && width <= 420) root.style.setProperty('--side-w', width + 'px');
  if (get('studymate.nav') === 'top') root.setAttribute('data-nav', 'top');
})();
