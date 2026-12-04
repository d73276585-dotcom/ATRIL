interface AtrilBrandIconProps {
  className?: string;
  alt?: string;
}

export function AtrilBrandIcon({
  className = 'h-8 w-8 rounded-xl',
  alt = 'ATRIL',
}: AtrilBrandIconProps) {
  return (
    <img
      src="./atril-logo.png"
      alt={alt}
      aria-hidden={alt === '' ? true : undefined}
      draggable={false}
      className={`bg-black object-cover select-none border border-amber-500/35 shadow-sm ${className}`}
    />
  );
}
