import type { JSX } from 'react';

const P: Record<string, JSX.Element> = {
  search: <path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10Zm4-1 3.5 3.5" />,
  close: <path d="m3.5 3.5 9 9m0-9-9 9" />,
  eye: (
    <>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  eyeOff: <path d="M2 2l12 12M6.5 4C7 3.7 7.5 3.5 8 3.5c4 0 6.5 4.5 6.5 4.5s-.7 1.3-2 2.5M9.5 12.2c-.5.2-1 .3-1.5.3-4 0-6.5-4.5-6.5-4.5s.8-1.4 2.2-2.7" />,
  target: (
    <>
      <circle cx="8" cy="8" r="5" />
      <path d="M8 1v3m0 8v3M1 8h3m8 0h3" />
    </>
  ),
  table: <path d="M2 3h12v10H2zM2 6.5h12M2 10h12M6 3v10" />,
  up: <path d="m4 10 4-4 4 4" />,
  down: <path d="m4 6 4 4 4-4" />,
  chevR: <path d="m6 3.5 4.5 4.5L6 12.5" />,
  chevL: <path d="M10 3.5 5.5 8l4.5 4.5" />,
  ext: <path d="M9 2.5h4.5V7M13.5 2.5 7 9M6 3.5H2.5v10h10V10" />,
  download: <path d="M8 2v8m-3.5-3L8 10.5 11.5 7M2.5 13.5h11" />,
  layers: <path d="m8 2 6 3-6 3-6-3 6-3Zm-6 6 6 3 6-3M2 11l6 3 6-3" />,
  bus: <path d="M4 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8h-11V4A1.5 1.5 0 0 1 4 2.5Zm-1.5 5h11M5 12v1.5M11 12v1.5" />,
  alert: <path d="M8 2 1.5 13.5h13L8 2Zm0 4.5v3.5m0 2v.5" />,
  follow: (
    <>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M8 1.5V4m0 8v2.5M1.5 8H4m8 0h2.5" />
    </>
  ),
  trash: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9" />,
  copy: <path d="M5.5 5.5h8v8h-8zM2.5 10.5v-8h8" />,
  cube: <path d="m8 1.5 5.5 3v7L8 14.5l-5.5-3v-7L8 1.5Zm0 6 5.5-3M8 7.5l-5.5-3M8 7.5v7" />,
};

export function Icon({ name, size = 14, className }: { name: keyof typeof P | string; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {P[name] ?? null}
    </svg>
  );
}

export function LogoMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10.25" stroke="#22d3ee" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="5.5" stroke="#22d3ee" strokeOpacity="0.55" strokeWidth="1.2" />
      <path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5" stroke="#22d3ee" strokeOpacity="0.7" strokeWidth="1.2" />
      <circle cx="12" cy="12" r="1.8" fill="#f59e0b" />
    </svg>
  );
}
