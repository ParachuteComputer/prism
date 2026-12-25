/**
 * Is there a Prism Server behind this shell? Every shell has one except the direct client (straight on
 * a Parachute hub), which says so once, before anything is drawn. Screens that only a server can fill
 * (agent, inbox, messages, workspace settings, sharing updates) ask here and are left out without one:
 * a missing feature is not offered, instead of failing when it is pressed.
 */
let present = true;
export function runWithoutPrismServer(): void { present = false; }
export const hasPrismServer = (): boolean => present;
