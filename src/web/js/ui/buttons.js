import { ICON_LARGE } from '../constants.js';
import { make } from './dom.js';
import { icon } from './icons.js';
import { withShortcut } from './platform.js';

/**
 * A button that shows only an icon. `label` is its accessible name and, unless `tooltip` says
 * otherwise, its native tooltip, so every icon button has both.
 * @param {object} options
 * @param {string} options.icon
 * @param {string} options.label
 * @param {string} [options.tooltip] what the tooltip says when it differs from the label
 * @param {import('./platform.js').Shortcut} [options.shortcut] shown in the tooltip and announced
 * @param {string} [options.className] classes besides `icon-button`
 * @param {number} [options.size] icon size
 * @param {() => void} [options.onClick]
 * @param {import('./dom.js').Props} [options.attributes] any other attribute
 * @returns {HTMLButtonElement}
 */
export function iconButton({
  icon: iconName,
  label,
  tooltip = label,
  shortcut,
  className,
  size = ICON_LARGE,
  onClick,
  attributes,
}) {
  return /** @type {HTMLButtonElement} */ (
    make(
      'button',
      {
        type: 'button',
        class: className === undefined ? 'icon-button' : `icon-button ${className}`,
        'aria-label': label,
        ...(shortcut === undefined ? { title: tooltip } : withShortcut(tooltip, shortcut)),
        ...(onClick === undefined ? null : { on: { click: () => onClick() } }),
        ...attributes,
      },
      icon(iconName, size),
    )
  );
}
