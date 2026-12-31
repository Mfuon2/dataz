// Navigation generations for data tabs: only the latest navigation of each tab may apply its metadata/SQL/results.
// Target identity (canApplyDataTabMetadata) can't tell apart the same table with a different whereInput or two quick
// clicks on the same table, so every navigation entry that can reuse a data tab (openTableTarget, sidebar openData)
// must invalidate old generations here, otherwise a late old request overwrites the new navigation.
const activeNavigationByTab = new Map<string, symbol>();

/** Start a navigation: invalidate the tab's old generation and return this one's token */
export function beginDataTabNavigation(tabId: string): symbol {
  const token = Symbol("data-tab-navigation");
  activeNavigationByTab.set(tabId, token);
  return token;
}

/** Whether this navigation is still the tab's latest generation */
export function isCurrentDataTabNavigation(tabId: string, token: symbol): boolean {
  return activeNavigationByTab.get(tabId) === token;
}

/** End a navigation: clear the entry if it still holds the latest generation; the Map only holds entries while navigation is in flight */
export function endDataTabNavigation(tabId: string, token: symbol): void {
  if (activeNavigationByTab.get(tabId) === token) activeNavigationByTab.delete(tabId);
}
