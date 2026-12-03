import { defineConfig } from 'vite';

// GitHub Pages serves the site at https://viperisopp.github.io/electrocrafting-final-infinity/
// so the production build needs the repo name as a path prefix. `npm run dev` stays at /.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/electrocrafting-final-infinity/' : '/',
}));
