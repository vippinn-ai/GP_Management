// The shared staging cashier can opt in to a single local USB rehearsal.
// Production and other tabs never contact the loopback service.
const stagingOrigin = "https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev";
const localBridge = "http://127.0.0.1:18765";
type Pairing = { token: string; customer: string };

function optedIn() {
  return location.origin === stagingOrigin && location.hash === "#pair-gpos";
}

let pairing: Promise<Pairing> | undefined;
function pair() {
  if (!pairing) {
    pairing = fetch(localBridge + "/pair", {
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(10000)
    })
      .then(async (response) => {
        if (!response.ok) throw Error("Staging printer pairing failed.");
        const value = (await response.json()) as Pairing;
        if (!/^F14 [A-Z0-9 -]{6,50}$/.test(value.customer) || !/^[A-Za-z0-9_-]{43}$/.test(value.token)) {
          throw Error("Unexpected staging printer identity.");
        }
        return value;
      })
      .catch((error) => {
        pairing = undefined;
        throw error;
      });
  }
  return pairing;
}
if (typeof window !== "undefined" && optedIn()) {
  void pair().catch(() => {
    /* Retry on the next actual print action. */
  });
}

export async function handoffStagingReceipt(billNumber: string, html: string): Promise<void> {
  if (!optedIn()) return;
  try {
    const device = await pair();
    const sheets = new DOMParser().parseFromString(html, "text/html").querySelectorAll(".receipt-shell");
    if (
      !sheets.length ||
      !Array.from(sheets).every((sheet) =>
        Array.from(sheet.querySelectorAll(".meta div")).some(
          (row) => row.textContent === "Customer: " + device.customer
        )
      )
    )
      return;
    const response = await fetch(localBridge + "/receipt", {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + device.token },
      body: JSON.stringify({ billNumber, html }),
      signal: AbortSignal.timeout(45000)
    });
    if (!response.ok) throw Error("Local printer returned HTTP " + response.status);
  } catch (error) {
    console.error("Staging receipt dispatch requires inspection.", error);
    window.alert("The bill is saved. Check the G-POS staging relay and physical paper before reprinting.");
  }
}
