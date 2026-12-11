import { useId } from 'react'

/**
 * 鲸喜的标志：圆角方形里一条微笑的白鲸，喷出的是金色星光。与应用图标（build/icon.svg）同一图形，
 * 这里裁掉图标四周留给系统的边距。
 */
export const AppLogo = ({ size = 28, className }: { size?: number; className?: string }) => {
  const id = useId().replace(/:/g, '')
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="100 100 824 824"
      aria-hidden
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={`${id}bg`} x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0" stopColor="#4E8FFF" />
          <stop offset="0.55" stopColor="#3B5BF5" />
          <stop offset="1" stopColor="#4A3BD6" />
        </linearGradient>
        <radialGradient id={`${id}glow`} cx="0.28" cy="0.12" r="0.8">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.26" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <path
          id={`${id}whale`}
          d="M792 560 C792 668 694 738 560 738 C450 738 370 706 318 648 C278 602 258 540 252 478 C212 476 178 456 160 420 C198 412 230 422 254 436 C258 402 282 370 318 350 C320 392 308 430 294 462 C296 498 318 520 346 520 C384 520 404 452 452 408 C492 372 538 358 586 358 C706 358 792 448 792 560 Z"
        />
        <clipPath id={`${id}clip`}>
          <use href={`#${id}whale`} />
        </clipPath>
      </defs>
      <rect x="100" y="100" width="824" height="824" rx="186" fill={`url(#${id}bg)`} />
      <rect x="100" y="100" width="824" height="824" rx="186" fill={`url(#${id}glow)`} />
      <g transform="translate(28 56)">
        <use href={`#${id}whale`} fill="#fff" />
        <g clipPath={`url(#${id}clip)`}>
          <path d="M280 632 C420 664 610 668 812 586 L812 760 L280 760 Z" fill="#DDE6FF" />
        </g>
        <circle cx="668" cy="512" r="25" fill="#24308C" />
        <path
          d="M700 586 C720 604 750 604 770 584"
          fill="none"
          stroke="#24308C"
          strokeWidth="13"
          strokeLinecap="round"
        />
        <path
          d="M600 178 C608 232 624 248 678 256 C624 264 608 280 600 334 C592 280 576 264 522 256 C576 248 592 232 600 178 Z"
          fill="#FFD25E"
        />
        <path
          d="M698 142 C702 166 709 173 733 177 C709 181 702 188 698 212 C694 188 687 181 663 177 C687 173 694 166 698 142 Z"
          fill="#FFE7A3"
        />
      </g>
    </svg>
  )
}
