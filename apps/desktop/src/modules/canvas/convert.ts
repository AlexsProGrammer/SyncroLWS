/**
 * Drawings of the old canvas (tldraw) → Excalidraw "skeleton" elements, which
 * `convertToExcalidrawElements` completes. Used once per canvas.
 *
 * The input is tldraw records, from IndexedDB or rebuilt from the
 * `canvas_shape` rows. Free of imports, so it can be tested on its own.
 */

export interface TldrawRecord {
  id: string;
  typeName?: string;
  type?: string;
  x?: number;
  y?: number;
  rotation?: number;
  index?: string;
  parentId?: string;
  fromId?: string;
  toId?: string;
  name?: string;
  opacity?: number;
  props?: Record<string, any>;
  meta?: Record<string, any>;
}

export type Skeleton = Record<string, any> & { id: string; type: string; x: number; y: number };

export interface ConvertedImage {
  fileId: string;
  /** Where the old canvas kept the bytes: an asset or data address. */
  src: string;
}

export interface Converted {
  elements: Skeleton[];
  images: ConvertedImage[];
  /** Images whose content is unknown. */
  missingImages: number;
}

const COLORS: Record<string, string> = {
  black: '#1e1e1e',
  grey: '#868e96',
  'light-violet': '#b197fc',
  violet: '#7048e8',
  blue: '#1971c2',
  'light-blue': '#4dabf7',
  yellow: '#f08c00',
  orange: '#e8590c',
  green: '#2f9e44',
  'light-green': '#69db7c',
  'light-red': '#ff8787',
  red: '#e03131',
  white: '#ffffff',
};
const STROKE: Record<string, number> = { s: 1, m: 2, l: 4, xl: 6 };
const FONT: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 };
/** Between two old pages, which lie side by side now. */
const PAGE_GAP = 400;

const color = (name: unknown): string => COLORS[name as string] ?? COLORS['black']!;
const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const byIndex = (a: TldrawRecord, b: TldrawRecord) => ((a.index ?? '') < (b.index ?? '') ? -1 : 1);

/** Plain text of tldraw's rich text (or of the old `text` property). */
export function plainText(props: Record<string, any> = {}): string {
  if (typeof props['text'] === 'string') return props['text'];
  const walk = (node: any): string =>
    node?.type === 'text' ? String(node.text ?? '') : (node?.content ?? []).map(walk).join('');
  return (props['richText']?.content ?? []).map(walk).join('\n').trim();
}

// ── draw strokes ─────────────────────────────────────────────────────────────

/** IEEE 754 half precision, little endian. */
function float16(view: DataView, offset: number): number {
  const bits = view.getUint16(offset, true);
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return 0;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/** A segment's points: first one as floats, then 16-bit differences. */
export function decodePath(path: string): [number, number][] {
  if (!path) return [];
  const bytes = Uint8Array.from(atob(path), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  if (bytes.length < 12) return [];
  let x = view.getFloat32(0, true);
  let y = view.getFloat32(4, true);
  const out: [number, number][] = [[x, y]];
  for (let offset = 12; offset + 6 <= bytes.length; offset += 6) {
    x += float16(view, offset);
    y += float16(view, offset + 2);
    out.push([x, y]);
  }
  return out;
}

function strokePoints(props: Record<string, any>): [number, number][] {
  const out: [number, number][] = [];
  for (const segment of props['segments'] ?? []) {
    if (typeof segment.path === 'string') out.push(...decodePath(segment.path));
    // Older versions stored the points as they are.
    else for (const p of segment.points ?? []) out.push([num(p.x), num(p.y)]);
  }
  return out;
}

// ── positions ────────────────────────────────────────────────────────────────

interface Placed {
  x: number;
  y: number;
  angle: number;
}

/** Position of a shape's origin on the canvas, following its frames and groups. */
function place(shape: TldrawRecord, shapes: Map<string, TldrawRecord>, depth = 0): Placed {
  const own = { x: num(shape.x), y: num(shape.y), angle: num(shape.rotation) };
  const parent = shapes.get(shape.parentId ?? '');
  if (!parent || depth > 20) return own;
  const p = place(parent, shapes, depth + 1);
  const cos = Math.cos(p.angle);
  const sin = Math.sin(p.angle);
  return {
    x: p.x + own.x * cos - own.y * sin,
    y: p.y + own.x * sin + own.y * cos,
    angle: p.angle + own.angle,
  };
}

/** tldraw turns around the origin, Excalidraw around the middle of the box. */
function box(at: Placed, w: number, h: number) {
  const cos = Math.cos(at.angle);
  const sin = Math.sin(at.angle);
  const cx = at.x + (w / 2) * cos - (h / 2) * sin;
  const cy = at.y + (w / 2) * sin + (h / 2) * cos;
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h, angle: at.angle };
}

const size = (shape: TldrawRecord): [number, number] => {
  const p = shape.props ?? {};
  const scale = num(p['scale'], 1);
  if (shape.type === 'note') return [200 * scale, (200 + num(p['growY'])) * scale];
  return [num(p['w'], 100), num(p['h'], 100) + num(p['growY'])];
};

/**
 * Where the line from `from` (inside the box) to `to` leaves the box, plus a
 * small gap: arrows stop at the shape, not in its middle.
 */
function edge(
  from: [number, number],
  to: [number, number],
  box: { x: number; y: number; width: number; height: number },
): [number, number] {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy);
  if (!length) return from;
  const reach = (delta: number, start: number, min: number, max: number) =>
    delta > 0 ? (max - start) / delta : delta < 0 ? (min - start) / delta : Infinity;
  const t = Math.min(
    reach(dx, from[0], box.x, box.x + box.width),
    reach(dy, from[1], box.y, box.y + box.height),
  );
  const at = Math.min(Math.max(t, 0) + 4 / length, 1);
  return [from[0] + dx * at, from[1] + dy * at];
}

// ── shapes ───────────────────────────────────────────────────────────────────

export function convertTldraw(records: TldrawRecord[]): Converted {
  const all = records.filter((r) => (r.typeName ?? 'shape') === 'shape' && r.type);
  const shapes = new Map(all.map((s) => [s.id, s]));
  const assets = new Map(records.filter((r) => r.typeName === 'asset').map((r) => [r.id, r]));
  const bindings = records.filter((r) => r.typeName === 'binding' && r.type === 'arrow');

  const pages = records.filter((r) => r.typeName === 'page').sort(byIndex);
  const pageOf = (shape: TldrawRecord): string => {
    let current = shape;
    for (let i = 0; i < 20 && shapes.has(current.parentId ?? ''); i += 1) {
      current = shapes.get(current.parentId!)!;
    }
    return current.parentId ?? 'page:page';
  };
  const pageIds = [...new Set([...pages.map((p) => p.id), ...all.map(pageOf)])].filter((id) =>
    all.some((s) => pageOf(s) === id),
  );

  const images: ConvertedImage[] = [];
  let missingImages = 0;
  const out: Skeleton[] = [];
  let pageLeft = 0;

  for (const pageId of pageIds) {
    const onPage = all.filter((s) => pageOf(s) === pageId).sort(byIndex);
    const positions = onPage.map((s) => place(s, shapes));
    const left = Math.min(...positions.map((p) => p.x));
    const right = Math.max(...onPage.map((s, i) => positions[i]!.x + size(s)[0]));
    const shift = pageIds.length > 1 ? pageLeft - left : 0;
    pageLeft += right - left + PAGE_GAP;

    const pageElements: Skeleton[] = [];
    for (const [i, shape] of onPage.entries()) {
      const props = shape.props ?? {};
      const at = { ...positions[i]!, x: positions[i]!.x + shift };
      const scale = num(props['scale'], 1);
      const style = {
        id: shape.id,
        strokeColor: color(props['color']),
        strokeWidth: STROKE[props['size']] ?? 2,
        strokeStyle: props['dash'] === 'dashed' || props['dash'] === 'dotted' ? props['dash'] : 'solid',
        backgroundColor: props['fill'] && props['fill'] !== 'none' ? color(props['color']) : 'transparent',
        fillStyle: props['fill'] === 'pattern' ? 'hachure' : 'solid',
        opacity: Math.round(num(shape.opacity, 1) * (props['fill'] === 'semi' ? 60 : 100)),
        ...(shapes.get(shape.parentId ?? '')?.type === 'group'
          ? { groupIds: [shape.parentId!] }
          : {}),
      };
      const text = plainText(props);
      const label = text
        ? {
            label: {
              text,
              fontSize: (FONT[props['size']] ?? 24) * scale,
              strokeColor: color(props['labelColor'] ?? props['color']),
            },
          }
        : {};
      const textElement = (value: string): Skeleton => ({
        ...style,
        type: 'text',
        x: at.x,
        y: at.y,
        angle: at.angle,
        text: value,
        fontSize: (FONT[props['size']] ?? 24) * scale,
      });

      if (shape.type === 'geo') {
        const geo = props['geo'];
        const type = geo === 'ellipse' || geo === 'oval' ? 'ellipse' : geo === 'diamond' ? 'diamond' : 'rectangle';
        pageElements.push({ ...style, type, ...box(at, ...size(shape)), ...label });
      } else if (shape.type === 'note') {
        pageElements.push({
          ...style,
          type: 'rectangle',
          ...box(at, ...size(shape)),
          strokeColor: 'transparent',
          backgroundColor: '#ffec99',
          fillStyle: 'solid',
          ...label,
        });
      } else if (shape.type === 'text') {
        if (text) pageElements.push(textElement(text));
      } else if (shape.type === 'draw' || shape.type === 'highlight') {
        const sx = num(props['scaleX'], 1) * scale;
        const sy = num(props['scaleY'], 1) * scale;
        const points = strokePoints(props).map(([x, y]) => [x * sx, y * sy] as [number, number]);
        const first = points[0];
        if (!first) continue;
        const relative = points.map(([x, y]) => [x - first[0], y - first[1]]);
        const highlight = shape.type === 'highlight';
        const cos = Math.cos(at.angle);
        const sin = Math.sin(at.angle);
        pageElements.push({
          ...style,
          type: 'freedraw',
          x: at.x + first[0] * cos - first[1] * sin,
          y: at.y + first[0] * sin + first[1] * cos,
          angle: at.angle,
          width: Math.max(...relative.map((p) => p[0]!)) - Math.min(...relative.map((p) => p[0]!)),
          height: Math.max(...relative.map((p) => p[1]!)) - Math.min(...relative.map((p) => p[1]!)),
          points: relative,
          pressures: [],
          simulatePressure: true,
          ...(highlight ? { opacity: 40, strokeWidth: (STROKE[props['size']] ?? 2) * 4 } : {}),
        });
      } else if (shape.type === 'arrow' || shape.type === 'line') {
        let points: [number, number][];
        const ends: { start?: { id: string }; end?: { id: string } } = {};
        if (shape.type === 'arrow') {
          const boxes: ReturnType<typeof box>[] = [];
          points = (['start', 'end'] as const).map((terminal, end) => {
            const binding = bindings.find(
              (b) => b.fromId === shape.id && b.props?.['terminal'] === terminal,
            );
            const target = shapes.get(binding?.toId ?? '');
            if (!target) {
              const p = props[terminal] ?? {};
              return [at.x + num(p.x), at.y + num(p.y)];
            }
            ends[terminal] = { id: target.id };
            // The stored end is stale for a bound arrow: use the anchor.
            const [w, h] = size(target);
            const anchor = binding!.props?.['normalizedAnchor'] ?? { x: 0.5, y: 0.5 };
            const placed = place(target, shapes);
            boxes[end] = box({ ...placed, x: placed.x + shift }, w, h);
            return [placed.x + shift + num(anchor.x, 0.5) * w, placed.y + num(anchor.y, 0.5) * h];
          });
          const [from, to] = points as [[number, number], [number, number]];
          if (boxes[0]) points[0] = edge(from, to, boxes[0]);
          if (boxes[1]) points[1] = edge(to, from, boxes[1]);
        } else {
          points = Object.values((props['points'] ?? {}) as Record<string, any>)
            .sort(byIndex)
            .map((p: any) => [at.x + num(p.x) * scale, at.y + num(p.y) * scale]);
        }
        const [x, y] = points[0] ?? [at.x, at.y];
        const head = (value: unknown) => (!value || value === 'none' ? null : 'arrow');
        pageElements.push({
          ...style,
          type: shape.type,
          x,
          y,
          points: points.map(([px, py]) => [px - x, py - y]),
          ...(shape.type === 'arrow'
            ? {
                startArrowhead: head(props['arrowheadStart']),
                endArrowhead: head(props['arrowheadEnd'] ?? 'arrow'),
                ...ends,
                ...label,
              }
            : {}),
        });
      } else if (shape.type === 'image') {
        const asset = assets.get(props['assetId'] ?? '');
        const src = asset?.props?.['src'] as string | undefined;
        if (!src) {
          missingImages += 1;
          continue;
        }
        const fileId = String(asset!.meta?.['hash'] ?? asset!.id);
        if (!images.some((image) => image.fileId === fileId)) images.push({ fileId, src });
        pageElements.push({ ...style, type: 'image', ...box(at, ...size(shape)), fileId });
      } else if (shape.type !== 'group' && shape.type !== 'frame') {
        const value = text || String(props['url'] ?? '');
        if (value) pageElements.push(textElement(value));
      }
    }

    // Frames last: they name their children.
    for (const [i, frame] of onPage.entries()) {
      if (frame.type !== 'frame') continue;
      const at = { ...positions[i]!, x: positions[i]!.x + shift };
      pageElements.push({
        id: frame.id,
        type: 'frame',
        ...box(at, ...size(frame)),
        name: String(frame.props?.['name'] ?? ''),
        children: onPage.filter((s) => s.parentId === frame.id && pageElements.some((e) => e.id === s.id)).map((s) => s.id),
      });
    }
    out.push(...pageElements);
  }

  return { elements: out, images, missingImages };
}
