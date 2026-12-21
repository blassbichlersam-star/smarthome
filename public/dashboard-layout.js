(function (root) {
  "use strict";

  const GRID_COLS = 12;
  const MAX_W = 12;
  const MAX_H = 6;

  function cloneItem(it) {
    return {
      bundle_id: it.bundle_id,
      x: it.x,
      y: it.y,
      w: it.w,
      h: it.h,
      label: typeof it.label === "string" ? it.label : "",
    };
  }

  function cloneItems(items) {
    return Array.isArray(items) ? items.map(cloneItem) : [];
  }

  function hits(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }

  function clampRect(rect, cols = GRID_COLS) {
    const w = Math.max(1, Math.min(Math.min(MAX_W, cols), Math.round(Number(rect.w) || 1)));
    const h = Math.max(1, Math.min(MAX_H, Math.round(Number(rect.h) || 1)));
    const x = Math.max(0, Math.min(cols - w, Math.round(Number(rect.x) || 0)));
    const y = Math.max(0, Math.round(Number(rect.y) || 0));
    return { ...rect, x, y, w, h };
  }

  function hasAnyOverlap(items) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (hits(items[i], items[j])) return true;
      }
    }
    return false;
  }

  function sortWidgetsReadingOrder(items) {
    return items.slice().sort((a, b) => {
      if (a.y !== b.y) return a.y - b.y;
      if (a.x !== b.x) return a.x - b.x;
      return (a.bundle_id || 0) - (b.bundle_id || 0);
    });
  }

  function findFirstFreeSlot(it, others, cols = GRID_COLS) {
    const w = Math.max(1, Math.min(cols, Math.round(Number(it.w) || 1)));
    const h = Math.max(1, Math.min(MAX_H, Math.round(Number(it.h) || 1)));
    for (let y = 0; y < 500; y++) {
      for (let x = 0; x + w <= cols; x++) {
        const candidate = { ...it, x, y, w, h };
        if (!others.some((o) => hits(candidate, o))) {
          return candidate;
        }
      }
    }
    return { ...it, x: 0, y: 0, w, h };
  }

  function compactVertical(items, pinnedId = null) {
    const ordered = sortWidgetsReadingOrder(items);
    const placed = [];
    if (pinnedId !== null) {
      const pinned = ordered.find((x) => x.bundle_id === pinnedId);
      if (pinned) placed.push(pinned);
    }
    for (const item of ordered) {
      if (pinnedId !== null && item.bundle_id === pinnedId) continue;
      let y = item.y;
      while (y > 0) {
        const test = { ...item, y: y - 1 };
        if (placed.some((p) => hits(test, p))) break;
        y -= 1;
      }
      item.y = y;
      placed.push(item);
    }
    return sortWidgetsReadingOrder(placed);
  }

  function resolveCollisionsPush(items, movingId) {
    const queue = [movingId];
    const maxOps = Math.max(64, items.length * items.length * 4);
    let ops = 0;

    while (queue.length > 0 && ops < maxOps) {
      ops += 1;
      const curId = queue.shift();
      const cur = items.find((i) => i.bundle_id === curId);
      if (!cur) continue;

      const colliders = items
        .filter((o) => o.bundle_id !== curId && hits(cur, o))
        .sort((a, b) => a.y - b.y || a.x - b.x);

      for (const col of colliders) {
        const nextY = cur.y + cur.h;
        if (col.y < nextY) {
          col.y = nextY;
          if (!queue.includes(col.bundle_id)) {
            queue.push(col.bundle_id);
          }
        }
      }
    }
    return items;
  }

  function resolveGridPlacement(origItems, movingId, targetX, targetY, opts) {
    const options = opts || {};
    const cols = options.cols || GRID_COLS;
    const allowSwap = options.allowSwap !== false;
    const compact = options.compact !== false;

    const next = cloneItems(origItems);
    const movingOrig = origItems.find((i) => i.bundle_id === movingId);
    const moving = next.find((i) => i.bundle_id === movingId);
    if (!moving || !movingOrig) {
      return { items: next, valid: false, swappedWith: null };
    }

    const clamped = clampRect({ ...moving, x: targetX, y: targetY }, cols);
    moving.x = clamped.x;
    moving.y = clamped.y;

    // Intuitive Homarr-style swap when dragging directly onto a same-sized sibling's origin
    let swappedWith = null;
    if (allowSwap) {
      const exactMatch = next.find(
        (o) =>
          o.bundle_id !== movingId &&
          o.w === moving.w &&
          o.h === moving.h &&
          o.x === moving.x &&
          o.y === moving.y,
      );
      if (exactMatch) {
        exactMatch.x = movingOrig.x;
        exactMatch.y = movingOrig.y;
        swappedWith = exactMatch.bundle_id;
        const resolved = compact ? compactVertical(next, movingId) : sortWidgetsReadingOrder(next);
        return { items: resolved, valid: !hasAnyOverlap(resolved), swappedWith };
      }
    }

    resolveCollisionsPush(next, movingId);
    const finalItems = compact ? compactVertical(next, movingId) : sortWidgetsReadingOrder(next);
    return { items: finalItems, valid: !hasAnyOverlap(finalItems), swappedWith };
  }

  function packItemsIntoGrid(items, cols = GRID_COLS) {
    const placed = [];
    for (const raw of items) {
      const base = clampRect(raw, cols);
      const slot = findFirstFreeSlot(base, placed, cols);
      placed.push({ ...base, x: slot.x, y: slot.y });
    }
    return placed;
  }

  function reorderMobileList(origItems, movingId, targetIndex, cols = GRID_COLS) {
    const ordered = sortWidgetsReadingOrder(cloneItems(origItems));
    const fromIdx = ordered.findIndex((i) => i.bundle_id === movingId);
    if (fromIdx === -1) return { items: ordered, valid: false };
    const clampedIdx = Math.max(0, Math.min(ordered.length - 1, Math.round(targetIndex)));
    if (fromIdx === clampedIdx) return { items: ordered, valid: true };
    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(clampedIdx, 0, moved);
    const packed = packItemsIntoGrid(ordered, cols);
    return { items: packed, valid: !hasAnyOverlap(packed) };
  }

  function isValidDropPoint(clientX, clientY, gridRect, margin = 72) {
    if (!gridRect || gridRect.width <= 0 || gridRect.height <= 0) return false;
    return (
      clientX >= gridRect.left - margin &&
      clientX <= gridRect.right + margin &&
      clientY >= gridRect.top - margin &&
      clientY <= gridRect.bottom + margin
    );
  }

  function layoutsEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const mapB = new Map(b.map((x) => [x.bundle_id, x]));
    for (const itemA of a) {
      const itemB = mapB.get(itemA.bundle_id);
      if (!itemB) return false;
      if (itemA.x !== itemB.x || itemA.y !== itemB.y || itemA.w !== itemB.w || itemA.h !== itemB.h) {
        return false;
      }
    }
    return true;
  }

  const api = {
    GRID_COLS,
    MAX_W,
    MAX_H,
    cloneItem,
    cloneItems,
    hits,
    clampRect,
    hasAnyOverlap,
    sortWidgetsReadingOrder,
    findFirstFreeSlot,
    compactVertical,
    resolveGridPlacement,
    packItemsIntoGrid,
    reorderMobileList,
    isValidDropPoint,
    layoutsEqual,
  };

  root.SHGridLayout = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
