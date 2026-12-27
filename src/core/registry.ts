import { createElement, useEffect, useReducer } from "react";
import { extensions } from "virtual:modules";
import { assemble, matches, type HostProps, type View } from "./extension";

export const registry = assemble(extensions);

export function useSlotChanges(slots: { subscribe?: (listener: () => void) => () => void }[]) {
  const [, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    const cleanups = slots.map(slot => slot.subscribe?.(refresh));
    return () => cleanups.forEach(cleanup => cleanup?.());
  }, [slots]);
}

export function renderSlots<C extends HostProps>(slots: View<C>[], ctx: C) {
  return slots.filter(slot => matches(slot, ctx))
    .map(({ id, Component }) => createElement(Component, { ...ctx, key: id }));
}
