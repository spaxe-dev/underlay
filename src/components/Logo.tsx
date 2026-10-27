export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg
      className="logo-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="logo-mark__tile" x="0.5" y="0.5" width="31" height="31" rx="8.5" />
      <path className="logo-mark__u" d="M9.4 8.5v7.7a6.6 6.6 0 0 0 13.2 0V8.5" />
      <circle className="logo-mark__dot" cx="24.2" cy="8" r="2.1" />
    </svg>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="brand" aria-label="Underlay">
      <Logo size={compact ? 24 : 27} />
      {!compact && <span className="brand__word">Underlay</span>}
    </span>
  );
}
