import type { AdminDataChangePatch } from "./dataGateway/types";
import type { AppData, ExpenseTemplate } from "./types";

export function replaceExpenseTemplate(data: AppData, id: string, current: ExpenseTemplate | null): AppData {
  const templates = data.expenseTemplates.filter(template => template.id !== id);
  if (current) templates.push(current);
  return { ...data, expenseTemplates: templates.sort((a, b) => a.title.localeCompare(b.title)),
    expenseTemplateOverrides: current ? data.expenseTemplateOverrides : data.expenseTemplateOverrides.filter(row => row.templateId !== id) };
}

type RecurringData = Pick<AppData, "expenseTemplates" | "expenseTemplateOverrides">;
function sameRecurringData(a: RecurringData, b: RecurringData) {
  return (a.expenseTemplates === b.expenseTemplates || JSON.stringify(a.expenseTemplates) === JSON.stringify(b.expenseTemplates)) &&
    (a.expenseTemplateOverrides === b.expenseTemplateOverrides || JSON.stringify(a.expenseTemplateOverrides) === JSON.stringify(b.expenseTemplateOverrides));
}

export function applyRecurringReportCheck<T extends RecurringData>(before: RecurringData, current: T, checked: RecurringData): T {
  // An acknowledged local override or toggle may race the independent Reports read.
  if (!sameRecurringData(before, current) || sameRecurringData(current, checked)) return current;
  return { ...current, ...checked };
}

type RecurringPatch = Pick<AdminDataChangePatch, "expenseTemplates" | "expenseTemplateIdsToDelete" |
  "expenseTemplateOverrides" | "expenseTemplateOverrideIdsToDelete">;

function applyReviewedChanges<T extends { id: string }>(base: T[], current: T[], writes: T[], deletes: string[]) {
  if (!writes.length && !deletes.length) return current;
  const before = new Map(base.map(row => [row.id, row]));
  const result = new Map(current.map(row => [row.id, row]));
  // A realtime row (including a deletion) can reach this browser before the legacy POST response.
  const unchanged = (id: string) => JSON.stringify(before.get(id)) === JSON.stringify(result.get(id));
  for (const row of writes) if (unchanged(row.id)) result.set(row.id, row);
  for (const id of deletes) if (unchanged(id)) result.delete(id);
  return Array.from(result.values());
}

export function reconcileLegacyRecurringPatch(base: RecurringData, current: RecurringData, patch: RecurringPatch): RecurringData {
  const expenseTemplates = applyReviewedChanges(base.expenseTemplates, current.expenseTemplates,
    patch.expenseTemplates, patch.expenseTemplateIdsToDelete);
  const present = new Set(expenseTemplates.map(template => template.id));
  const expenseTemplateOverrides = applyReviewedChanges(base.expenseTemplateOverrides, current.expenseTemplateOverrides,
    patch.expenseTemplateOverrides.filter(row => present.has(row.templateId)), patch.expenseTemplateOverrideIdsToDelete);
  return { expenseTemplates, expenseTemplateOverrides };
}

export interface RecurringChanges {
  templateIds: string[];
  overrideIds: string[];
  templates: AppData["expenseTemplates"];
  overrides: AppData["expenseTemplateOverrides"];
}

export function applyRecurringChanges(data: AppData, changed: RecurringChanges): AppData {
  const templates = new Set(changed.templateIds);
  const overrides = new Set(changed.overrideIds);
  const deleted = new Set(templates);
  changed.templates.forEach(template => deleted.delete(template.id));
  return { ...data,
    expenseTemplates: [...data.expenseTemplates.filter(row => !templates.has(row.id)), ...changed.templates]
      .sort((a, b) => a.title.localeCompare(b.title)),
    expenseTemplateOverrides: [...data.expenseTemplateOverrides.filter(row => !overrides.has(row.id)), ...changed.overrides]
      .filter(row => !deleted.has(row.templateId)).sort((a, b) => b.monthKey.localeCompare(a.monthKey)) };
}

export interface BackfillOffer {
  templateId: string;
  organizationId: string;
  userId: string;
  revision: string;
  january: string;
}

export function offeredJanuary(submissionMonth: string | undefined, startMonth: string) {
  if (!submissionMonth || !/^\d{4}-(0[1-9]|1[0-2])$/.test(submissionMonth) ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth) || submissionMonth.endsWith("-01")) return null;
  const january = submissionMonth.slice(0, 4) + "-01";
  return january < startMonth ? january : null;
}

export function canBackfillReviewedStart(current: string | undefined, reviewed: string, january: string) {
  return current === reviewed && /^\d{4}-(0[1-9]|1[0-2])$/.test(current) && january < current;
}

// Store each decision separately so two tabs cannot overwrite unrelated offers.
const offerPrefix = "game-parlour-management-system/template-backfill/v1/";
function offerKey(offer: Pick<BackfillOffer, "organizationId" | "userId" | "templateId">) {
  return offerPrefix + [offer.organizationId, offer.userId, offer.templateId].map(encodeURIComponent).join("/");
}
export function rememberBackfillOffer(storage: Storage, offer: BackfillOffer) {
  if (!storage.getItem(offerKey(offer) + "/resolved") && !storage.getItem(offerKey(offer))) storage.setItem(offerKey(offer), JSON.stringify(offer));
}
export function dismissBackfillOffer(storage: Storage, offer: BackfillOffer) {
  // An in-flight duplicate Create receipt from another browser tab can arrive after Keep.
  storage.setItem(offerKey(offer) + "/resolved", "1");
  storage.removeItem(offerKey(offer));
}
export function readBackfillOffers(storage: Storage, userId?: string | null, organizationId?: string) {
  const result: BackfillOffer[] = [];
  if (!userId || !organizationId) return result;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(offerPrefix) || key.endsWith("/resolved") || storage.getItem(key + "/resolved")) continue;
    try {
      const offer = JSON.parse(storage.getItem(key) ?? "null") as BackfillOffer | null;
      if (offer?.userId === userId && offer.organizationId === organizationId && offerKey(offer) === key) result.push(offer);
    } catch { /* Ignore malformed historical browser storage. */ }
  }
  return result;
}
