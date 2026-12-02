import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

type Wake = (eventId: string) => void;
type Subscription = {
  listeners: Set<Wake>;
  channel?: RealtimeChannel;
  retired?: RealtimeChannel;
  removal?: Promise<unknown>;
};
const subscriptions = new WeakMap<SupabaseClient, Map<string, Subscription>>();

// Broadcast carries only a durable event ID. The observer always reads its authorized list or receipt.
export function subscribeToRegisterWake(client: SupabaseClient, org: string, wake: Wake) {
  const venues = subscriptions.get(client) ?? new Map<string, Subscription>();
  subscriptions.set(client, venues);
  let existing = venues.get(org);
  if (!existing) venues.set(org, existing = { listeners: new Set() });
  const entry = existing;
  entry.listeners.add(wake);

  function connect() {
    if (!entry.listeners.size || entry.channel || entry.removal) return;
    if (entry.retired && client.getChannels().includes(entry.retired)) return;
    entry.retired = undefined;
    const channel = client.channel("f13-register:" + org, { config: { private: true } });
    entry.channel = channel;
    channel.on("broadcast", { event: "register_dirty" }, ({ payload }) => {
      if (entry.channel !== channel) return;
      const id = payload?.event_id;
      if (typeof id === "string" && id.length > 0 && id.length <= 200)
        for (const listener of entry.listeners) listener(id);
    }).subscribe();
  }
  connect();
  return () => {
    if (!entry.listeners.delete(wake) || entry.listeners.size || !entry.channel) return;
    const leaving = entry.channel;
    entry.channel = undefined;
    entry.retired = leaving;
    // Supabase reuses a channel by topic until removeChannel finishes.
    function finishRemoval() {
      // Even an unsuccessful leave can complete its SDK teardown. Check the
      // channel registry before reusing the same topic after a timeout.
      entry.removal = undefined;
      if (client.getChannels().includes(leaving)) return;
      entry.retired = undefined;
      if (entry.listeners.size) connect();
      else venues.delete(org);
    }
    entry.removal = client.removeChannel(leaving).then(finishRemoval, finishRemoval);
  };
}
