import { useEffect } from 'react';
import { Skeleton } from './Skeleton';
import { markChunkPending } from './chunkPending';

/**
 * Route-level Suspense fallback. A route whose heading is known up front passes `title`, so the real
 * <h1> is on screen from the first frame (React holds a lazy page back for up to 300 ms after the
 * fallback appears, even when its chunk is already cached) and only the body is a skeleton.
 */
export function RouteSkeleton({ title }: { title?: string }) {
  useEffect(() => markChunkPending(), []);
  return (
    <div data-skeleton aria-busy="true" className="w-full max-w-4xl space-y-6">
      {title ? <h1 className="t-title text-fg">{title}</h1> : <Skeleton className="h-8 w-48" />}
      <div className="rounded-lg border border-border bg-surface p-6 space-y-4">
        <Skeleton className="h-6 w-36" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-10 w-28" />
      </div>
    </div>
  );
}
