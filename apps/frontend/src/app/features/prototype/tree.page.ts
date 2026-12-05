import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatTreeModule } from '@angular/material/tree';
import { MatTabsModule } from '@angular/material/tabs';
import { MatButtonModule } from '@angular/material/button';
import { IconComponent, PageHeaderComponent } from '../../design-system';
import { TREE, type TreeNode } from './fake-data';

@Component({
  selector: 'rl-tree-page',
  imports: [MatTreeModule, MatTabsModule, MatButtonModule, IconComponent, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Dossiers"
      subtitle="Les droits sont définis sur le dossier racine et hérités par les descendants."
      [crumbs]="[{ label: 'Accueil', link: '/prototype/tableau-de-bord' }, { label: 'Dossiers' }]"
    />
    <div class="layout">
      <mat-tree
        #tree="matTree"
        [dataSource]="data"
        [childrenAccessor]="children"
        aria-label="Arborescence des dossiers"
      >
        <mat-nested-tree-node *matTreeNodeDef="let node">
          <div class="mat-tree-node">
            @if (node.children?.length) {
              <button mat-icon-button matTreeNodeToggle [attr.aria-label]="'Déplier ' + node.name">
                <rl-icon class="chev" [class.open]="tree.isExpanded(node)" name="chevron-right" />
              </button>
            } @else {
              <span class="spacer"></span>
            }
            <rl-icon [name]="node.icon" />&nbsp;{{ node.name }}
          </div>
          @if (tree.isExpanded(node)) {
            <div role="group"><ng-container matTreeNodeOutlet /></div>
          }
        </mat-nested-tree-node>
      </mat-tree>
      <section>
        <mat-tab-group>
          <mat-tab label="Contenu"
            ><p class="rl-doc">Sélectionnez un dossier pour afficher son contenu.</p></mat-tab
          >
          <mat-tab label="Droits"
            ><p class="rl-doc">
              Personnes autorisées sur la racine : référent technique (lecture, export).
            </p></mat-tab
          >
          <mat-tab label="Activité"><p class="rl-doc">Aucune activité (prototype).</p></mat-tab>
        </mat-tab-group>
      </section>
    </div>
  `,
  styles: `
    .layout {
      display: grid;
      grid-template-columns: minmax(14rem, 20rem) 1fr;
      gap: var(--rl-space-6);
    }
    [role='group'] {
      padding-left: var(--rl-space-6);
    }
    .chev {
      transition: transform 0.1s;
    }
    .chev.open {
      transform: rotate(90deg);
    }
    .spacer {
      width: 2.5rem;
    }
    @media (max-width: 56rem) {
      .layout {
        grid-template-columns: 1fr;
      }
    }
  `,
})
export class TreePage {
  protected readonly data = TREE;
  protected readonly children = (n: TreeNode) => n.children ?? [];
}
