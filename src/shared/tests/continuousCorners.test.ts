import { describe, expect, it } from 'vitest';

import { continuousRectPath, cornerOutline, innerBox } from '@/shared/continuousCorners';

describe('iOS continuous corners', () => {
  it('eases each corner over 1.6r of both edges it joins', () => {
    const path = continuousRectPath({ x: 0, y: 0, width: 100, height: 60 }, [10, 10, 10, 10]);
    expect(path.startsWith('M0 44L0 16c')).toBe(true);
    expect(path).toContain('L84 0c');
    expect(path).toContain('L100 44c');
    expect(path.endsWith('Z')).toBe(true);
  });

  it('tends to a plain circular arc when the box is too small for the ease, as a capsule does', () => {
    // 20 high: the radius is capped at 10 and the ease has no room, so the corner is a quarter circle.
    const path = continuousRectPath({ x: 0, y: 0, width: 40, height: 20 }, [28, 28, 28, 28]);
    expect(path.startsWith('M0 10L0 10c')).toBe(true);
    expect(path).toContain('a10 10 0 0 1 10 -10');
  });

  it('a square corner draws no curve', () => {
    expect(continuousRectPath({ x: 0, y: 0, width: 40, height: 20 }, [0, 0, 0, 0])).toBe('M0 20L0 0L40 0L40 20L0 20Z');
  });

  it('insets the inner edge by each side, and each radius by the wider side it meets', () => {
    expect(innerBox({ x: 0, y: 0, width: 100, height: 60 }, [28, 28, 6, 28], [1, 2, 1, 2])).toEqual({
      box: { x: 2, y: 1, width: 96, height: 58 },
      radii: [26, 26, 4, 26],
    });
  });

  it('draws the line as the outer and inner edges, and clips half a px outside the outline', () => {
    const outline = cornerOutline(100, 60, [10, 10, 10, 10], [1, 1, 1, 1]);
    expect(outline.fill).toBe(continuousRectPath({ x: 0, y: 0, width: 100, height: 60 }, [10, 10, 10, 10]));
    expect(outline.line).toBe(outline.fill + continuousRectPath({ x: 1, y: 1, width: 98, height: 58 }, [9, 9, 9, 9]));
    expect(outline.clip).toBe(continuousRectPath({ x: -0.5, y: -0.5, width: 101, height: 61 }, [10.5, 10.5, 10.5, 10.5]));
  });
});
