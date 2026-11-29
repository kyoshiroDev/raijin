import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RjIcon } from '../icon/icon';
import { currentPath, isNavItemActive, type RjNavItem } from './nav-item';

/**
 * Raccourcis du header sous 1024 px vers les entrées secondaires (Scan de wallet, et Radar s'il est ouvert) : la barre
 * d'onglets reste à 4 entrées. Icônes de 44 px, libellé accessible (et mention, ex. « Pro ») en
 * `aria-label` et `title`. Chargé en différé par la coque (hors chemin du LCP).
 */
@Component({
  selector: 'rj-header-shortcuts',
  imports: [RjIcon, RouterLink],
  template: `
    <nav [attr.aria-label]="label()">
      <ul class="flex items-center gap-1">
        @for (item of items(); track item.path) {
          @let active = isActive(item, path());
          <li>
            <a
              [routerLink]="item.path"
              [attr.aria-current]="active ? 'page' : null"
              [attr.aria-label]="item.tag ? item.label + ', ' + item.tag : item.label"
              [attr.title]="item.label"
              class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md transition-colors duration-150 ease-raijin hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              [class.bg-surface-raised]="active"
              [class.text-ink]="active"
              [class.text-ink-muted]="!active"
            >
              <rj-icon [name]="item.icon" [size]="20" />
            </a>
          </li>
        }
      </ul>
    </nav>
  `,
  host: { class: 'contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RjHeaderShortcuts {
  readonly items = input.required<readonly RjNavItem[]>();
  readonly label = input('Autres écrans');

  protected readonly path = currentPath();
  protected readonly isActive = isNavItemActive;
}
