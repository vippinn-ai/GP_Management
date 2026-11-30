import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabaseClient } from "../backend";
import { resolveNormalizedOrganizationId } from "../dataGateway/normalizedOrganization";
import { defaultTaxCatalog, type TaxCatalog } from "../taxCatalog";

const localKey = "bp-local-tax-catalog-v1";
function readLocal(): TaxCatalog {
  const value = window.localStorage.getItem(localKey);
  return value ? JSON.parse(value) : defaultTaxCatalog;
}

export function useTaxCatalog(remote: boolean, userId?: string | null, organizationId?: string) {
  const scope = userId ? JSON.stringify([userId, remote ? organizationId ?? "" : "local"]) : "";
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [data, setData] = useState<{ scope: string; config: TaxCatalog }>();
  const [error, setError] = useState("");
  const refresh = useCallback(async (): Promise<TaxCatalog> => {
    if (!scope) throw new Error("Sign in to load tax categories.");
    try {
      let config: TaxCatalog;
      if (remote) {
        const org = organizationId ?? await resolveNormalizedOrganizationId();
        const result = await getSupabaseClient().rpc("read_tax_catalog", { p_org: org });
        if (result.error) throw new Error(result.error.message);
        config = result.data as TaxCatalog;
      } else config = readLocal();
      if (scope !== currentScope.current) throw new Error("The signed-in venue changed.");
      setData(old => old?.scope === scope && old.config.revision >= config.revision ? old : { scope, config });
      setError("");
      return config;
    } catch (e) {
      if (currentScope.current === scope) setError(e instanceof Error ? e.message : "Tax settings could not be loaded.");
      throw e;
    }
  }, [scope, organizationId, remote]);

  useEffect(() => {
    if (!scope) return;
    const reload = () => { void refresh().catch(() => {}); };
    reload();
    const interval = window.setInterval(reload, 60000);
    window.addEventListener("focus", reload);
    window.addEventListener("storage", reload);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", reload);
      window.removeEventListener("storage", reload);
    };
  }, [scope, refresh]);

  const save = async (next: TaxCatalog) => {
    if (!scope || data?.scope !== scope) throw new Error("Load the venue tax settings before saving.");
    let config: TaxCatalog;
    if (remote) {
      const org = organizationId ?? await resolveNormalizedOrganizationId();
      const result = await getSupabaseClient().rpc("save_tax_catalog", {
        p_org: org, p_revision: next.revision, p_categories: next.categories, p_assignments: next.assignments
      });
      if (result.error) throw new Error(result.error.message);
      config = result.data;
    } else {
      if (readLocal().revision !== next.revision) throw new Error("Tax settings changed. Reload before saving.");
      config = { ...next, revision: next.revision + 1, changedBy: userId ?? undefined, changedAt: new Date().toISOString() };
      window.localStorage.setItem(localKey, JSON.stringify(config));
    }
    if (scope === currentScope.current) { setData({ scope, config }); setError(""); }
  };
  return {
    taxConfig: data?.scope === scope ? data.config : defaultTaxCatalog,
    taxCatalogReady: Boolean(scope && data?.scope === scope),
    taxCatalogError: error,
    refreshTaxCatalog: refresh,
    saveTaxCatalog: save
  };
}
