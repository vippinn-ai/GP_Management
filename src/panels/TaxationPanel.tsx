import { useState, type FormEvent } from "react";
import { defaultTaxCategoryId } from "../sectionPricing";
import { draftReceiptComponents } from "../receiptTaxTable";
import { standardTaxIds, type TaxCatalog, type TaxCategory } from "../taxCatalog";
import type { InventoryItem } from "../types";

interface Props {
  config: TaxCatalog;
  ready: boolean;
  loadError: string;
  inventory: InventoryItem[];
  onSave: (catalog: TaxCatalog) => Promise<void>;
  onReload: () => Promise<TaxCatalog>;
}

export function TaxationPanel({ config, ready, loadError, inventory, onSave, onReload }: Props) {
  const [draft, setDraft] = useState<TaxCatalog | undefined>();
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkCategory, setBulkCategory] = useState("food");
  const [search, setSearch] = useState("");
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const view = draft ?? config;
  const active = view.categories.filter(category => !category.retired);
  const rows = inventory.filter(item => (!onlyUnassigned || !view.assignments[item.id]) &&
    (item.name + " " + item.category).toLowerCase().includes(search.toLowerCase()));
  const isStale = !!draft && config.revision !== draft.revision;

  function changeCategory(id: string, changes: Partial<TaxCategory>) {
    setDraft({ ...view, categories: view.categories.map(c => c.id === id ? { ...c, ...changes } : c) });
    setMessage("");
  }
  function assign(ids: string[], id: string) {
    const assignments = { ...view.assignments };
    ids.forEach(itemId => { assignments[itemId] = id; });
    setDraft({ ...view, assignments });
    setMessage("");
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving || isStale) return;
    setSaving(true);
    setMessage("");
    try {
      const categories = draft.categories.map(c => ({
        ...c, name: c.name.trim(), components: c.components.map(r => ({ ...r, name: r.name.trim() }))
      }));
      if (new Set(categories.map(c => c.name.toLowerCase())).size !== categories.length)
        throw new Error("Use a distinct name for each category.");
      for (const category of categories) {
        if (!category.name || category.components.some(r => !r.name) ||
            new Set(category.components.map(r => r.name.toLowerCase())).size !== category.components.length)
          throw new Error("Enter a category name and distinct names for its components.");
      }
      await onSave({ ...draft, categories });
      setDraft(undefined); setSelected([]); setMessage("Tax settings saved.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Unable to save tax settings.");
    } finally { setSaving(false); }
  }
  async function reload() {
    try { await onReload(); setDraft(undefined); setSelected([]); setMessage("Latest settings loaded."); }
    catch (e) { setMessage(e instanceof Error ? e.message : "Unable to load tax settings."); }
  }
  return <section className="panel">
    <div className="panel-header"><div><h2>Taxation</h2><p>Tax collection is off. All sales use 0%.</p></div>
      <a className="secondary-button" href="?preview=tax-receipt" target="_blank" rel="noreferrer">Open bill previews</a></div>
    {config.changedAt && <p className="muted">Revision {config.revision} · Saved {new Date(config.changedAt).toLocaleString("en-IN")}</p>}
    {(loadError || isStale) && <p role="alert" className="warning-banner">{loadError || "Settings changed on another till. Reload the latest settings before applying your edits."}</p>}
    {message && <p role="status">{message}</p>}
    <button type="button" className="ghost-button" disabled={saving} onClick={() => void reload()}>{draft ? "Discard edits and reload" : "Reload settings"}</button>
    <form onSubmit={save}><fieldset disabled={!ready || saving} className="tax-fieldset">
      <h3>Tax categories and draft rates</h3>
      <div className="tax-category-list">{view.categories.map(c => <section className="section-block" key={c.id}>
        <div className="tax-category-heading">
          {standardTaxIds.has(c.id) ? <strong>{c.name}</strong> :
            <label>Category name<input maxLength={40} required value={c.name} onChange={e => changeCategory(c.id,{ name:e.target.value })}/></label>}
          <span>Draft rate {Number(c.components.reduce((sum,r) => sum+r.percent,0).toFixed(2))}%</span>
          {!standardTaxIds.has(c.id) && <button type="button" className="ghost-button" disabled={!c.retired && Object.values(view.assignments).includes(c.id)}
            onClick={() => changeCategory(c.id, { retired: !c.retired })}>{c.retired ? "Restore category" : "Retire category"}</button>}
        </div>
        <details><summary>Preview draft tax on ₹100</summary>
          <table className="draft-tax-table"><thead><tr><th>Tax</th><th>Rate</th><th>Amount (₹)</th></tr></thead>
            <tbody>{draftReceiptComponents(c.id, c.components).map(row => <tr key={row.name}>
              <td>{row.name}</td><td>{row.rate}</td><td>{row.amount}</td>
            </tr>)}</tbody></table>
        </details>
        {c.components.map((r,i) => <div key={i} className="tax-component">
          <label>Component name<input required maxLength={24} value={r.name} placeholder="CGST, SGST or VAT" onChange={e =>
            changeCategory(c.id,{components:c.components.map((v,j) => i === j ? {...v,name:e.target.value} : v)})}/></label>
          <label>Draft percentage<input required type="number" min="0" max="100" step=".01" value={r.percent} onChange={e =>
            changeCategory(c.id,{components:c.components.map((v,j) => i === j ? {...v,percent:Number(e.target.value)} : v)})}/></label>
          <button type="button" className="ghost-button" onClick={() => changeCategory(c.id,{components:c.components.filter((_,j) => i !== j)})}>Remove component</button>
        </div>)}
        {!c.retired && c.components.length < 8 && <button type="button" className="ghost-button" onClick={() => changeCategory(c.id,{components:[...c.components,{name:"",percent:0}]})}>Add component</button>}
      </section>)}</div>
      <button type="button" className="secondary-button" disabled={view.categories.length >= 100} onClick={() => setDraft({...view,categories:[...view.categories,
        {id:"custom-"+crypto.randomUUID(),name:"",retired:false,components:[]}]})}>Add tax category</button>
      <h3>Inventory assignments</h3>
      <div className="tax-filters">
        <label>Search inventory<input value={search} onChange={e => {setSearch(e.target.value);setSelected([]);}}/></label>
        <label className="checkbox-field"><input type="checkbox" checked={onlyUnassigned} onChange={e => {setOnlyUnassigned(e.target.checked);setSelected([]);}}/>Show items awaiting review</label>
        <label>Assign selected items to<select value={bulkCategory} onChange={e => setBulkCategory(e.target.value)}>
          {active.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button type="button" disabled={!selected.length || !active.some(c => c.id===bulkCategory)} onClick={() => {assign(selected,bulkCategory);setSelected([]);}}>Apply to selected ({selected.length})</button>
      </div>
      <div className="table-wrap"><table><thead><tr>
        <th><input type="checkbox" aria-label="Select all visible items" checked={!!rows.length && rows.every(i => selected.includes(i.id))}
          onChange={e => setSelected(e.target.checked ? rows.map(i => i.id) : [])}/></th>
        <th>Item</th><th>Inventory category</th><th>Tax category</th><th>Assignment</th>
      </tr></thead><tbody>{rows.map(item => <tr key={item.id}>
        <td><input type="checkbox" aria-label={`Select ${item.name}`} checked={selected.includes(item.id)} onChange={e =>
          setSelected(e.target.checked ? [...selected,item.id] : selected.filter(id => id !== item.id))}/></td>
        <td>{item.name}{item.active ? "" : " (archived)"}</td><td>{item.category || "—"}</td>
        <td><select aria-label={`Tax category for ${item.name}`} value={view.assignments[item.id] ?? item.taxCategoryId ?? defaultTaxCategoryId(item)}
          onChange={e => assign([item.id],e.target.value)}>{active.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
        <td>{view.assignments[item.id] ? "Assigned" : "Proposed"}</td>
      </tr>)}</tbody></table></div>
      <button type="submit" className="primary-button" disabled={!draft || isStale}>{saving ? "Saving…" : "Save tax settings"}</button>
    </fieldset></form>
  </section>;
}
