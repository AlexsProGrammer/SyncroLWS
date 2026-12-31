import { describe, expect, it } from 'vitest';
import { convertTldraw, decodePath, type TldrawRecord } from './convert';

/** The encoding of the old canvas: floats, then half-precision differences. */
function encode(first: [number, number], deltas: number[]): string {
  const view = new DataView(new ArrayBuffer(12 + deltas.length * 6));
  view.setFloat32(0, first[0], true);
  view.setFloat32(4, first[1], true);
  view.setFloat32(8, 0.5, true);
  // 1.0 and 2.0 in half precision.
  const half: Record<number, number> = { 1: 0x3c00, 2: 0x4000 };
  deltas.forEach((d, i) => {
    view.setUint16(12 + i * 6, half[d]!, true);
    view.setUint16(14 + i * 6, half[d]!, true);
  });
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)));
}

const shape = (id: string, type: string, props: object, extra: object = {}): TldrawRecord => ({
  id,
  typeName: 'shape',
  type,
  x: 0,
  y: 0,
  rotation: 0,
  index: 'a1',
  parentId: 'page:one',
  props,
  ...extra,
});

describe('conversion of old drawings', () => {
  it('reads the points of a stroke', () => {
    expect(decodePath(encode([3, 4], [1, 2]))).toEqual([
      [3, 4],
      [4, 5],
      [6, 7],
    ]);
  });

  it('keeps shapes, labels, bound arrows, two pages and images', () => {
    const { elements, images, missingImages } = convertTldraw([
      { id: 'page:one', typeName: 'page', index: 'a1' },
      { id: 'page:two', typeName: 'page', index: 'a2' },
      shape('shape:box', 'geo', {
        geo: 'ellipse',
        w: 100,
        h: 50,
        richText: { content: [{ content: [{ type: 'text', text: 'Start' }] }] },
      }),
      shape('shape:other', 'geo', { geo: 'rectangle', w: 100, h: 50 }, { x: 300, index: 'a2' }),
      shape('shape:arrow', 'arrow', { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }, { index: 'a3' }),
      {
        id: 'binding:1',
        typeName: 'binding',
        type: 'arrow',
        fromId: 'shape:arrow',
        toId: 'shape:box',
        props: { terminal: 'start', normalizedAnchor: { x: 0.5, y: 0.5 } },
      },
      {
        id: 'binding:2',
        typeName: 'binding',
        type: 'arrow',
        fromId: 'shape:arrow',
        toId: 'shape:other',
        props: { terminal: 'end', normalizedAnchor: { x: 0.5, y: 0.5 } },
      },
      shape(
        'shape:picture',
        'image',
        { w: 10, h: 10, assetId: 'asset:1' },
        { parentId: 'page:two' },
      ),
      { id: 'asset:1', typeName: 'asset', props: { src: 'asset://x.png' }, meta: { hash: 'h1' } },
    ]);

    expect(missingImages).toBe(0);
    expect(images).toEqual([{ fileId: 'h1', src: 'asset://x.png' }]);
    const byId = Object.fromEntries(elements.map((e) => [e.id, e]));
    expect(byId['shape:box']).toMatchObject({
      type: 'ellipse',
      width: 100,
      label: { text: 'Start' },
    });
    // From edge to edge (plus a small gap), not from middle to middle.
    expect(byId['shape:arrow']).toMatchObject({
      x: 104,
      y: 25,
      points: [
        [0, 0],
        [192, 0],
      ],
      start: { id: 'shape:box' },
      end: { id: 'shape:other' },
    });
    // The second page lies to the right of the first one.
    expect(byId['shape:picture']!.x).toBeGreaterThan(400);
  });

  it('rebuilds from rows without bindings or assets and counts lost images', () => {
    const rows = [
      shape('shape:a', 'draw', { segments: [{ path: encode([0, 0], [1]) }] }, { parentId: 'page:page' }),
      shape('shape:b', 'image', { w: 1, h: 1, assetId: 'asset:gone' }, { parentId: 'page:page' }),
    ];
    const { elements, missingImages } = convertTldraw(rows);
    expect(elements.map((e) => e.type)).toEqual(['freedraw']);
    expect(missingImages).toBe(1);
  });
});
