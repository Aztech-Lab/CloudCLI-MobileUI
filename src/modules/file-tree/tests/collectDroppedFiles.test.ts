import { describe, expect, it } from 'vitest';

import { collectDroppedFiles } from '@/modules/file-tree/hooks/useFileTreeUpload';

/**
 * A browser hands out a drop's items only while the drop event is being
 * dispatched: once the handler awaits, every item reads as nothing. The fake
 * list detaches itself the moment the first file is read asynchronously.
 */
function droppedFiles(names: string[]): DataTransfer {
  let detached = false;
  const items = names.map((name) => {
    const file = new File(['x'], name);
    const entry = {
      isFile: true,
      isDirectory: false,
      name,
      file: (resolve: (file: File) => void) => {
        detached = true;
        queueMicrotask(() => resolve(file));
      },
    };
    return {
      kind: 'file',
      webkitGetAsEntry: () => (detached ? null : entry),
      getAsFile: () => (detached ? null : file),
    };
  });
  return { items, files: [] } as unknown as DataTransfer;
}

describe('collectDroppedFiles', () => {
  it('keeps every dropped file, not only the first', async () => {
    const files = await collectDroppedFiles(droppedFiles(['a.txt', 'b.txt', 'c.txt']));
    expect(files.map((file) => file.name)).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });
});
