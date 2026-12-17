import { useEffect, useState } from 'react';

/**
 * [local] An object URL for `blob` while it is given, revoked when it changes or the component
 * unmounts. `undefined` for null, and for the one render before a new blob's URL exists.
 */
export function useObjectUrl(blob: Blob | null): string | undefined {
  const [made, setMade] = useState<{ blob: Blob; url: string } | null>(null);

  useEffect(() => {
    if (!blob) {
      return;
    }
    const url = URL.createObjectURL(blob);
    // oxlint-disable-next-line react/set-state-in-effect -- the object URL is an external resource, created and revoked with this effect
    setMade({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  return blob && made?.blob === blob ? made.url : undefined;
}
