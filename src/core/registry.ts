import { createElement } from "react";
import { extensions } from "virtual:modules";
import { assemble, matches, type HostProps, type View } from "./extension";

export const registry = assemble(extensions);

export function renderSlots<C extends HostProps>(slots: View<C>[], ctx: C) {
  return slots.filter(slot => matches(slot, ctx))
    .map(({ id, Component }) => createElement(Component, { ...ctx, key: id }));
}
