import { ICON_SMALL } from '../constants.js';
import { quotaRows, quotaTitle } from '../lib/quota.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { meter } from './meter.js';

/** @typedef {import('../../../protocol.js').PlanQuota} PlanQuota */

export function createQuota() {
  const root = make('div', {
    class: 'quota',
    role: 'group',
    'aria-label': 'Plan usage limits',
    hidden: true,
  });
  let quotaKey = '';

  return {
    el: root,
    /**
     * @param {PlanQuota|null} plan
     * @param {number} now
     */
    update(plan, now) {
      const rows = plan === null ? [] : quotaRows(plan, now);
      const title = plan === null ? '' : quotaTitle(plan, now);
      const key = JSON.stringify([rows, title]);
      if (key === quotaKey) {
        return;
      }
      quotaKey = key;
      root.hidden = rows.length === 0;
      root.title = title;
      setChildren(
        root,
        rows.map((row) =>
          make(
            'div',
            { class: 'quota-row' },
            make('span', { class: 'quota-label' }, row.label),
            meter({
              className: 'quota-meter',
              reading: { percent: row.percent, level: row.level, label: row.description },
            }),
            make('span', { class: 'quota-percent' }, `${row.percent}%`),
            // Kept when empty so the columns of the rows stay aligned
            make(
              'span',
              { class: 'quota-left' },
              ...(row.left === null ? [] : [icon('hourglass', ICON_SMALL), row.left]),
            ),
          ),
        ),
      );
    },
  };
}
