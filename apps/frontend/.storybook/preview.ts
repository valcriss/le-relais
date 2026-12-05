import 'zone.js';
import type { Preview } from '@storybook/angular';

/** Chaque story est rendue dans les thèmes clair et sombre via la barre d'outils. */
const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Thème',
      toolbar: {
        title: 'Thème',
        items: [
          { value: 'light', title: 'Clair' },
          { value: 'dark', title: 'Sombre' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light' },
  decorators: [
    (story, context) => {
      document.documentElement.setAttribute('data-theme', String(context.globals['theme']));
      return story();
    },
  ],
  parameters: { layout: 'padded' },
};
export default preview;
