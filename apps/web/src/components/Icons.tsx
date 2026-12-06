import type { ComponentProps } from 'react';

const paths = {
  wallet: 'M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6m19 6h-5a2 2 0 0 0 0 4h5',
  search: 'M21 21l-4.5-4.5M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  'arrow-back': 'M19 12H5m7-7-7 7 7 7',
  'chevron-down': 'm6 9 6 6 6-6',
  candlestick: 'M4 6h4v8H4zm2-3v3m0 8v7m10-4h4V9h-4zm2-14v6m0 8v4',
  'cloud-off': 'm3 3 18 18m-4-4H7a4 4 0 0 1-1-7.9M9 6a6 6 0 0 1 9.8 3.1A4 4 0 0 1 21 15',
  alert: 'M12 8v4m0 4h.01M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3Z',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 5 2.2c-1 .8-2 1.3-2 2.8m0 3h.01',
  hourglass: 'M6 3h12M6 21h12M7 3v3c0 3 3 4 5 6-2 2-5 3-5 6v3m10-18v3c0 3-3 4-5 6 2 2 5 3 5 6v3',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v5m0-8h.01',
  'external-link': 'M13 5h6v6m0-6-9 9m8-1v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  receipt: 'M5 3l2 1.5L9 3l3 1.5L15 3l2 1.5L19 3v18l-2-1.5-2 1.5-3-1.5L9 21l-2-1.5L5 21V3Zm4 5h6m-6 4h6m-6 4h4',
  refresh: 'M20 4v5h-5m5 0A8 8 0 1 0 20 15',
  'trend-down': 'm3 6 7 7 4-4 7 7m-5 0h5v-5',
  'trend-up': 'm3 18 7-7 4 4 7-7m-5 0h5v5',
  minus: 'M5 12h14',
  copy: 'M8 8h13v13H8zM5 16H3V3h13v2',
  check: 'm5 12 4 4L19 6',
  'swap-vert': 'M7 16V4m0 0-3 3m3-3 3 3m7-3v12m0 0-3-3m3 3 3-3',
} as const;

export type IconName = keyof typeof paths;

type IconProps = Omit<ComponentProps<'svg'>, 'children'> & { name: IconName; size?: number | string };

/** Decorative glyph: put the accessible name on the containing control or visible text. */
export function Icon({ name, size = 20, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
