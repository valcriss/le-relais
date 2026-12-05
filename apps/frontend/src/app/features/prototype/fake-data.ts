// Données synthétiques uniquement : aucun nom, adresse ou service réel.
import type { StatusKind } from '../../design-system';

export interface TreeNode {
  name: string;
  icon: 'folder' | 'server' | 'globe' | 'key-round' | 'receipt' | 'images' | 'book-open';
  children?: TreeNode[];
}

export const TREE: TreeNode[] = [
  {
    name: 'Infrastructure OVH',
    icon: 'server',
    children: [
      { name: 'Serveur exemple-01', icon: 'server' },
      {
        name: 'Sites professionnels',
        icon: 'globe',
        children: [{ name: 'Site vitrine exemple', icon: 'globe' }],
      },
    ],
  },
  {
    name: 'Documents personnels',
    icon: 'folder',
    children: [{ name: 'Contrats', icon: 'receipt' }],
  },
  { name: 'Souvenirs', icon: 'images' },
  { name: 'Comptes et accès', icon: 'key-round' },
  { name: 'Guides de fermeture', icon: 'book-open' },
];

export interface DocRow {
  name: string;
  kind: string;
  updated: string;
  state: StatusKind;
  stateLabel: string;
}

export const DOCS: DocRow[] = [
  {
    name: 'Procédure de restauration du site',
    kind: 'Markdown',
    updated: '2026-11-28',
    state: 'success',
    stateLabel: 'À jour',
  },
  {
    name: 'Contrat hébergement (exemple).pdf',
    kind: 'PDF',
    updated: '2026-09-02',
    state: 'warning',
    stateLabel: 'À revoir',
  },
  {
    name: 'Contacts prestataires',
    kind: 'Contacts',
    updated: '2026-10-14',
    state: 'success',
    stateLabel: 'À jour',
  },
  {
    name: 'Consignes comptes en ligne',
    kind: 'Markdown',
    updated: '2026-06-30',
    state: 'danger',
    stateLabel: 'Périmé',
  },
];

export const RECIPE_STEPS = [
  {
    title: 'Exporter la base de données',
    detail: 'Service « base-exemple », format SQL compressé',
    icon: 'database',
  },
  {
    title: 'Archiver le volume de fichiers',
    detail: 'Volume « uploads-exemple », lecture seule',
    icon: 'archive',
  },
  {
    title: 'Calculer les empreintes',
    detail: 'SHA-256 de chaque fichier de l’archive',
    icon: 'shield-check',
  },
  {
    title: 'Copier vers la destination',
    detail: 'Destination « stockage-exemple »',
    icon: 'download',
  },
] as const;

export const GALLERY = Array.from({ length: 8 }, (_, i) => ({
  label: `Photo exemple ${i + 1}`,
  hue: (i * 40) % 360,
}));
