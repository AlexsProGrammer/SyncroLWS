/**
 * Renders only the rows in sight. All rows have the same height. With
 * `minColumnWidth` it lays the items out as a grid.
 */
import * as React from 'react';

/** Used until the container has a size (and in tests, which have none). */
const FALLBACK = { height: 800, width: 800 };
const OVERSCAN = 6;
const GAP = 8;

export function VirtualList<T>({
  items,
  rowHeight,
  minColumnWidth,
  getKey,
  children,
  className,
  onScroll,
}: {
  items: readonly T[];
  rowHeight: number;
  minColumnWidth?: number;
  getKey: (item: T) => string;
  children: (item: T) => React.ReactNode;
  className?: string;
  onScroll?: (el: HTMLElement) => void;
}): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  const [top, setTop] = React.useState(0);
  const [size, setSize] = React.useState(FALLBACK);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setSize({ height: el.clientHeight || FALLBACK.height, width: el.clientWidth || FALLBACK.width });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columns = minColumnWidth ? Math.max(1, Math.floor((size.width + GAP) / (minColumnWidth + GAP))) : 1;
  const rows = Math.ceil(items.length / columns);
  const first = Math.max(0, Math.min(rows - 1, Math.floor(top / rowHeight)) - OVERSCAN);
  const last = Math.min(rows, Math.ceil((top + size.height) / rowHeight) + OVERSCAN);
  const shown = items.slice(first * columns, last * columns);

  return (
    <div
      ref={ref}
      className={className}
      style={{ overflowY: 'auto' }}
      onScroll={(e) => {
        setTop(e.currentTarget.scrollTop);
        onScroll?.(e.currentTarget);
      }}
    >
      <div style={{ height: rows * rowHeight, position: 'relative' }}>
        <div
          style={{
            position: 'absolute',
            top: first * rowHeight,
            left: 0,
            right: 0,
            display: 'grid',
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            columnGap: GAP,
          }}
        >
          {shown.map((item) => (
            <div key={getKey(item)} style={{ height: rowHeight }} className="overflow-hidden" data-row>
              {children(item)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
