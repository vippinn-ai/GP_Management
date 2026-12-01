import { afterEach, expect, it, vi } from "vitest";
import { readPeerBillDetail, readPeerRegister } from "./peerView";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("../backend", () => ({ getSupabaseClient: () => ({ rpc }) }));
const digest = "a".repeat(64);
afterEach(() => vi.clearAllMocks());
it.each([undefined, false, 0, [], null])(
  "rejects a malformed or unverified initial register projection (%s)",
  async (projection) => {
    rpc.mockReturnValue({ abortSignal: async () => ({ data: { digest, projection }, error: null }) });
    await expect(readPeerRegister("org", {}, 50, null, new AbortController().signal)).rejects.toThrow();
  }
);
it("only accepts an unchanged detail when its digest matches the requested one", async () => {
  rpc.mockReturnValue({ abortSignal: async () => ({ data: { digest, projection: null }, error: null }) });
  await expect(readPeerBillDetail("org", "bill", digest, new AbortController().signal)).resolves.toEqual({
    digest,
    page: null
  });
  await expect(readPeerBillDetail("org", "bill", "b".repeat(64), new AbortController().signal)).rejects.toThrow();
});
