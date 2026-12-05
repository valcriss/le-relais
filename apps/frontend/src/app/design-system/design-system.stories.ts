import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { BreadcrumbsComponent } from './breadcrumbs';
import { CalloutComponent } from './callout';
import { EmptyStateComponent } from './empty-state';
import { LogoComponent } from './logo';
import { PageHeaderComponent } from './page-header';
import { StatusBadgeComponent } from './status-badge';
import { ThemeToggleComponent } from './theme-toggle';

const meta: Meta = {
  title: 'Design system',
  decorators: [applicationConfig({ providers: [provideRouter([])] })],
};
export default meta;
type Story = StoryObj;

export const Statuts: Story = {
  render: () => ({
    moduleMetadata: { imports: [StatusBadgeComponent] },
    template: `<p style="display:flex;gap:8px;flex-wrap:wrap">
      <rl-status-badge kind="success">Connecté</rl-status-badge>
      <rl-status-badge kind="warning">Ancienne</rl-status-badge>
      <rl-status-badge kind="danger">Échec</rl-status-badge>
      <rl-status-badge kind="info">Brouillon</rl-status-badge>
      <rl-status-badge>Inconnu</rl-status-badge></p>`,
  }),
};

export const Encadres: Story = {
  render: () => ({
    moduleMetadata: { imports: [CalloutComponent] },
    template: `
      <rl-callout kind="info" title="Information">Texte d’information.</rl-callout>
      <rl-callout kind="success" title="Succès">Opération terminée.</rl-callout>
      <rl-callout kind="warning" title="Avertissement">Action sensible.</rl-callout>
      <rl-callout kind="danger" title="Danger">Action irréversible.</rl-callout>`,
  }),
};

export const EtatVide: Story = {
  render: () => ({
    moduleMetadata: { imports: [EmptyStateComponent] },
    template: `<rl-empty-state icon="folder" title="Aucun document" message="Ce dossier ne contient encore rien." />`,
  }),
};

export const EnTeteDePage: Story = {
  render: () => ({
    moduleMetadata: { imports: [PageHeaderComponent] },
    template: `<rl-page-header title="Dossiers" subtitle="Sous-titre"
      [crumbs]="[{label:'Accueil',link:'/'},{label:'Dossiers'}]" />`,
  }),
};

export const FilDAriane: Story = {
  render: () => ({
    moduleMetadata: { imports: [BreadcrumbsComponent] },
    template: `<rl-breadcrumbs [items]="[{label:'A',link:'/a'},{label:'B',link:'/b'},{label:'C'}]" />`,
  }),
};

export const IdentiteEtTheme: Story = {
  render: () => ({
    moduleMetadata: { imports: [LogoComponent, ThemeToggleComponent] },
    template: `<rl-logo /> <rl-theme-toggle />`,
  }),
};
