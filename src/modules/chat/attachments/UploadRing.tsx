import { cn } from '@/shared/utils';

const RADIUS = 9;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** Dash offset of an indeterminate ring: a quarter of the circle shows, spinning. */
const SPINNER_ARC = CIRCUMFERENCE * 0.75;

type UploadRingProps = {
  /** 0..1, or null while the upload has not started sending (the ring spins). */
  progress: number | null;
  className?: string;
};

/**
 * [local] A thin progress ring drawn in `currentColor`, so it takes the colour
 * of whatever it sits on: the send key's ink, or the foreground over a
 * thumbnail. Used by the send key and the composer's attachment chips.
 */
export default function UploadRing({ progress, className }: UploadRingProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      data-slot="upload-ring"
      className={cn(progress === null && 'animate-spin', className)}
    >
      <circle cx="12" cy="12" r={RADIUS} stroke="currentColor" strokeOpacity={0.25} strokeWidth={2.5} />
      <circle
        cx="12"
        cy="12"
        r={RADIUS}
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeDasharray={CIRCUMFERENCE}
        strokeDashoffset={progress === null ? SPINNER_ARC : CIRCUMFERENCE * (1 - progress)}
        transform="rotate(-90 12 12)"
        className="transition-[stroke-dashoffset] duration-200 ease-out"
      />
    </svg>
  );
}
