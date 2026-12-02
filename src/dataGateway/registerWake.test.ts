import { expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { subscribeToRegisterWake } from "./registerWake";

it("waits for the prior channel to leave before reconnecting the same venue", async () => {
  function channel() {
    return { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() };
  }
  let finish!: () => void;
  const first = channel(), second = channel();
  const sdk = {
    getChannels: () => [],
    channel: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second),
    removeChannel: vi.fn(() => new Promise<void>(resolve => { finish = resolve; }))
  };
  const client = sdk as unknown as SupabaseClient;
  const previous = vi.fn(), current = vi.fn();
  const stop = subscribeToRegisterWake(client, "venue", previous);
  stop();
  const unmount = subscribeToRegisterWake(client, "venue", current);
  expect(sdk.channel).toHaveBeenCalledTimes(1);
  first.on.mock.calls[0][2]({payload: {event_id: "late"}});
  expect(previous).not.toHaveBeenCalled();
  expect(current).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(sdk.channel).toHaveBeenCalledTimes(2));
  expect(sdk.channel).toHaveBeenLastCalledWith("f13-register:venue", {config: {private: true}});
  const receive = second.on.mock.calls[0][2];
  for (const payload of [{}, {event_id: ""}, {event_id: 1}, {event_id: "x".repeat(201)}]) receive({payload});
  receive({payload: {event_id: "committed", id: "provider-id"}});
  expect(current.mock.calls).toEqual([["committed"]]);
  unmount();
  finish();
});
