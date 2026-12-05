import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  LucideActivity,
  LucideArchive,
  LucideBookOpen,
  LucideContainer,
  LucideDatabase,
  LucideDownload,
  LucideFiles,
  LucideFolder,
  LucideGlobe,
  LucideImages,
  LucideKeyRound,
  LucideListChecks,
  LucideMail,
  LucidePower,
  LucideRefreshCw,
  LucideReceipt,
  LucideServer,
  LucideSettings,
  LucideShieldCheck,
  LucideUsers,
  LucideDynamicIcon,
  LucideMenu,
  LucideSearch,
  LucideSun,
  LucideMoon,
  LucideMonitor,
  LucideChevronRight,
  LucideCircleCheck,
  LucideTriangleAlert,
  LucideCircleX,
  LucideInfo,
  LucideClock,
  LucideLogOut,
  LucideHouse,
  LucideCircleHelp,
  LucideFileText,
  LucidePlus,
  LucideTrash2,
  LucideUpload,
  type LucideIcon,
} from '@lucide/angular';

/** Icônes Lucide autorisées (docs/23). Ajouter ici toute nouvelle icône utilisée. */
const ICONS = {
  folder: LucideFolder,
  server: LucideServer,
  container: LucideContainer,
  files: LucideFiles,
  images: LucideImages,
  globe: LucideGlobe,
  'key-round': LucideKeyRound,
  receipt: LucideReceipt,
  mail: LucideMail,
  archive: LucideArchive,
  database: LucideDatabase,
  users: LucideUsers,
  'book-open': LucideBookOpen,
  'list-checks': LucideListChecks,
  'shield-check': LucideShieldCheck,
  activity: LucideActivity,
  download: LucideDownload,
  settings: LucideSettings,
  power: LucidePower,
  'refresh-cw': LucideRefreshCw,
  menu: LucideMenu,
  search: LucideSearch,
  sun: LucideSun,
  moon: LucideMoon,
  monitor: LucideMonitor,
  'chevron-right': LucideChevronRight,
  'circle-check': LucideCircleCheck,
  'triangle-alert': LucideTriangleAlert,
  'circle-x': LucideCircleX,
  info: LucideInfo,
  clock: LucideClock,
  'log-out': LucideLogOut,
  house: LucideHouse,
  help: LucideCircleHelp,
  'file-text': LucideFileText,
  plus: LucidePlus,
  trash: LucideTrash2,
  upload: LucideUpload,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export const isIconName = (name: string): name is IconName => Object.hasOwn(ICONS, name);

/** Icône décorative (aria-hidden) : toujours accompagnée d'un libellé texte. */
@Component({
  selector: 'rl-icon',
  imports: [LucideDynamicIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg
    [lucideIcon]="icon()"
    [size]="size()"
    [strokeWidth]="1.75"
    aria-hidden="true"
  ></svg>`,
  styles: `
    :host {
      display: inline-flex;
      vertical-align: middle;
      flex: none;
    }
  `,
})
export class IconComponent {
  readonly name = input.required<IconName>();
  readonly size = input(16);
  protected readonly icon = computed(() => ICONS[this.name()]);
}
