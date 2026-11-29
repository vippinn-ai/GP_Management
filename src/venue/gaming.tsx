import { useState } from "react";
import { money, type Tab } from "./client";
import type { ComboPackage } from "../types";
export type GameState = {
  combos?: ComboPackage[];
  stations: { id: string; name: string; active: boolean }[];
  inventory: { id: string; itemId: string; name: string; unitPaise: number; stockQty: number; units: number }[];
  sessions: { id: string; stationId: string; tabId: string; status: string; ltpEligible: boolean; playMode: string }[];
};
type Props = { tab: Tab; game: GameState; run: (action: string, data: Record<string, unknown>) => Promise<boolean> };
export function Gaming({ tab, game, run }: Props) {
  const [station, setStation] = useState("");
  const [mode, setMode] = useState("solo");
  const [result, setResult] = useState("");
  const [item, setItem] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [comboId, setCombo] = useState("");
  const [choicesByGroup, setChoicesByGroup] = useState<Record<string, string[]>>({});
  const active = game.sessions.find((s) => s.tabId === tab.id && s.status !== "closed");
  const choices = game.stations.filter(
    (s) => s.active && !game.sessions.some((g) => g.status !== "closed" && g.stationId === s.id)
  );
  const combos = (game.combos ?? []).filter(
    (c) => c.active && (c.type === "consumables" || (active && c.stationIds.includes(active.stationId)))
  );
  const selected = combos.find((c) => c.id === comboId);
  const needsResult = !!active?.ltpEligible && active.playMode === "solo";
  const command = (action: string, payload: Record<string, unknown> = {}) =>
    run(action, { tabId: tab.id, revision: tab.revision, ...payload });
  if (!game.stations.length && !game.inventory.length && !combos.length) return null;
  return (
    <section>
      <h3>Gaming and stock</h3>
      {active && (
        <p>
          {game.stations.find((s) => s.id === active.stationId)?.name} · {active.status}
        </p>
      )}
      <div className="fields">
        <label>
          Gaming station
          <select value={station} onChange={(e) => setStation(e.target.value)}>
            <option value="">Choose station</option>
            {choices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {!active && (
          <label>
            Play mode
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="solo">Solo</option>
              <option value="group">Group</option>
            </select>
          </label>
        )}
        {needsResult && (
          <label>
            LTP result
            <select value={result} onChange={(e) => setResult(e.target.value)}>
              <option value="">Choose outcome</option>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
            </select>
          </label>
        )}
      </div>
      <div className="actions">
        {!active ? (
          <button
            disabled={!choices.some((s) => s.id === station)}
            onClick={() =>
              void command("game_start", { stationId: station, playMode: mode }).then((ok) => {
                if (ok) setStation("");
              })
            }
          >
            Start play
          </button>
        ) : (
          <>
            <button onClick={() => void command(active.status === "paused" ? "game_resume" : "game_pause")}>
              {active.status === "paused" ? "Resume play" : "Pause play"}
            </button>
            <button
              disabled={(needsResult && !result) || !choices.some((s) => s.id === station)}
              onClick={() =>
                void command("game_hop", { stationId: station, outcome: result }).then((ok) => {
                  if (ok) {
                    setStation("");
                    setResult("");
                  }
                })
              }
            >
              Hop station
            </button>
            <button
              disabled={needsResult && !result}
              onClick={() =>
                void command("game_end", { outcome: result }).then((ok) => {
                  if (ok) setResult("");
                })
              }
            >
              End play
            </button>
          </>
        )}
      </div>
      {game.inventory.length > 0 && (
        <form
          className="fields"
          onSubmit={(e) => {
            e.preventDefault();
            void command("game_item", { itemId: item, quantity }).then((ok) => {
              if (ok) {
                setQuantity(1);
                setItem("");
              }
            });
          }}
        >
          <label>
            Catalog item
            <select required value={item} onChange={(e) => setItem(e.target.value)}>
              <option value="">Choose item</option>
              {game.inventory.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} · {money(i.unitPaise)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Stock quantity
            <input
              type="number"
              min="1"
              max="10000"
              required
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
            />
          </label>
          <button>Add catalog item</button>
        </form>
      )}
      {combos.length > 0 && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (selected && (await command("game_combo", { comboId: selected.id, choices: choicesByGroup }))) {
              setCombo("");
              setChoicesByGroup({});
            }
          }}
        >
          <label>
            Combo package
            <select
              value={selected?.id ?? ""}
              required
              onChange={(e) => {
                setCombo(e.target.value);
                setChoicesByGroup({});
              }}
            >
              <option value="">Choose combo</option>
              {combos.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {money(Math.round(c.price * 100))}
                </option>
              ))}
            </select>
          </label>
          {selected?.choiceGroups.map((group) =>
            Array.from({ length: group.requiredQuantity }, (_, i) => (
              <label key={group.id + "-" + i}>
                {group.label} {i + 1}
                <select
                  required
                  value={choicesByGroup[group.id]?.[i] ?? ""}
                  onChange={(e) => {
                    const values = [...(choicesByGroup[group.id] ?? [])];
                    values[i] = e.target.value;
                    setChoicesByGroup({ ...choicesByGroup, [group.id]: values });
                  }}
                >
                  <option value="">Choose item</option>
                  {group.optionIds.map((id) => (
                    <option key={id} value={id}>
                      {game.inventory.find((item) => item.id === id)?.name ?? id}
                    </option>
                  ))}
                </select>
              </label>
            ))
          )}
          <button disabled={!selected}>Add combo package</button>
        </form>
      )}
      {(active || tab.lines.some((l) => l.gameSource) || game.sessions.some((g) => g.tabId === tab.id)) && (
        <details>
          <summary>Reject gaming and catalog charges</summary>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const reason = new FormData(form).get("reason");
              if (await command("game_reject", { reason })) form.reset();
            }}
          >
            <p>This releases the gaming station and cancels all gaming and catalog charges on this tab.</p>
            <label>
              Rejection reason
              <input name="reason" required />
            </label>
            <button disabled={tab.paidPaise > 0}>Reject game charges</button>
          </form>
        </details>
      )}
    </section>
  );
}
