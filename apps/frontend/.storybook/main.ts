import type { StorybookConfig } from '@storybook/angular';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.ts'],
  core: { disableTelemetry: true },
  framework: { name: '@storybook/angular', options: {} },
};
export default config;
