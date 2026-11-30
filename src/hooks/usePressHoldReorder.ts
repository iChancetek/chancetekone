'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

interface PressHoldReorderOptions<T> {
  items: T[];
  enabled: boolean;
  /** Hold duration in ms before pressing anywhere on a row activates drag (default: 220ms). Grip handle activates immediately. */
  holdDelayMs?: number;
  /** Called with the committed new ordered array when the user releases the dragged song. */
  onCommitOrder: (reordered: T[]) => void;
}

/**
 * Cross-device Press-and-Hold Drag-to-Reorder hook powered by Pointer Events.
 * Works seamlessly on iPhone, iPad, Android smartphones/tablets, AND desktop mice/trackpads
 * (where HTML5 `draggable` fails on mobile touchscreens).
 */
export function usePressHoldReorder<T>({
  items,
  enabled,
  holdDelayMs = 220,
  onCommitOrder,
}: PressHoldReorderOptions<T>) {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [liveItems, setLiveItems] = useState<T[]>(items);

  const itemsRef = useRef<T[]>(items);
  const draggingIdxRef = useRef<number | null>(null);
  const startIdxRef = useRef<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const startYRef = useRef<number>(0);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowElementsRef = useRef<Map<number, HTMLElement>>(new Map());
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Sync external items when not actively dragging
  useEffect(() => {
    if (draggingIdxRef.current === null) {
      setLiveItems(items);
      itemsRef.current = items;
    }
  }, [items]);

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const activateDrag = useCallback((index: number, pointerId: number) => {
    clearHoldTimer();
    draggingIdxRef.current = index;
    startIdxRef.current = index;
    pointerIdRef.current = pointerId;
    setDraggingIndex(index);
    // Tactile mobile feedback when press-and-hold locks onto a song
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(18);
      }
    } catch {}
  }, []);

  const handleGlobalPointerMove = useCallback((e: PointerEvent) => {
    if (pointerIdRef.current !== null && e.pointerId !== pointerIdRef.current) return;

    // If still waiting for hold timer and finger moved significantly, cancel hold so user can scroll naturally!
    if (draggingIdxRef.current === null) {
      if (holdTimerRef.current && Math.abs(e.clientY - startYRef.current) > 10) {
        clearHoldTimer();
        pointerIdRef.current = null;
      }
      return;
    }

    e.preventDefault();

    // Gentle auto-scroll if dragging near top/bottom edge of scrollable list container
    const scroller = containerRef.current;
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      if (e.clientY < rect.top + 38) {
        scroller.scrollTop -= 12;
      } else if (e.clientY > rect.bottom - 38) {
        scroller.scrollTop += 12;
      }
    }

    const currentIdx = draggingIdxRef.current;
    const currentList = itemsRef.current;
    let targetIdx = currentIdx;

    // Compare pointer Y against the vertical midpoints of rendered song rows
    for (let i = 0; i < currentList.length; i++) {
      const el = rowElementsRef.current.get(i);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (i < currentIdx && e.clientY < midY) {
        targetIdx = i;
        break;
      }
      if (i > currentIdx && e.clientY > midY) {
        targetIdx = i;
      }
    }

    if (targetIdx !== currentIdx) {
      const updated = [...currentList];
      const [moved] = updated.splice(currentIdx, 1);
      updated.splice(targetIdx, 0, moved);
      itemsRef.current = updated;
      draggingIdxRef.current = targetIdx;
      setLiveItems(updated);
      setDraggingIndex(targetIdx);
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(8);
        }
      } catch {}
    }
  }, []);

  const finishDrag = useCallback(() => {
    clearHoldTimer();
    const finalIdx = draggingIdxRef.current;
    const initialIdx = startIdxRef.current;
    draggingIdxRef.current = null;
    startIdxRef.current = null;
    pointerIdRef.current = null;
    setDraggingIndex(null);

    if (finalIdx !== null && initialIdx !== null && finalIdx !== initialIdx) {
      onCommitOrder(itemsRef.current);
    }
  }, [onCommitOrder]);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('pointermove', handleGlobalPointerMove, { passive: false });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', handleGlobalPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [enabled, handleGlobalPointerMove, finishDrag]);

  const registerRowRef = (index: number) => (el: HTMLElement | null) => {
    if (el) {
      rowElementsRef.current.set(index, el);
    } else {
      rowElementsRef.current.delete(index);
    }
  };

  /**
   * Attach to a song row (`onPointerDown`): press & hold for `holdDelayMs` to lift & move song up/down.
   */
  const onRowPointerDown = (index: number) => (e: React.PointerEvent<HTMLElement>) => {
    if (!enabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, select, textarea')) return;

    pointerIdRef.current = e.pointerId;
    startYRef.current = e.clientY;
    clearHoldTimer();
    holdTimerRef.current = setTimeout(() => {
      activateDrag(index, e.pointerId);
    }, holdDelayMs);
  };

  /**
   * Attach to the dedicated Grip Handle (`onPointerDown` + `touch-action: none`): instant drag on press!
   */
  const onHandlePointerDown = (index: number) => (e: React.PointerEvent<HTMLElement>) => {
    if (!enabled) return;
    e.stopPropagation();
    e.preventDefault();
    startYRef.current = e.clientY;
    activateDrag(index, e.pointerId);
  };

  return {
    containerRef,
    displayItems: draggingIndex !== null ? liveItems : items,
    draggingIndex,
    isDragging: draggingIndex !== null,
    registerRowRef,
    onRowPointerDown,
    onHandlePointerDown,
  };
}

