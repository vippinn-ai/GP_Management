import type { Frame } from "./frames";

export interface FrameAllocation {
  frame: Frame;
  calculatedPaise: number;
  settleRupees: number;
}

/** Recorded frame prices are already rounded to paise by the frame command. */
export function allocateFrames(frames: readonly Frame[]): FrameAllocation[] {
  let totalPaise = 0;
  let previousRupees = 0;
  return frames
    .filter((frame) => !frame.removed)
    .map((frame) => {
      const calculatedPaise = Math.round(frame.amount * 100);
      totalPaise += calculatedPaise;
      if (calculatedPaise < 0 || calculatedPaise / 100 !== frame.amount || !Number.isSafeInteger(totalPaise + 50)) {
        throw new Error("Frame price is outside the supported settlement range.");
      }
      const roundedRupees = Math.floor((totalPaise + 50) / 100);
      const settleRupees = roundedRupees - previousRupees;
      previousRupees = roundedRupees;
      return { frame, calculatedPaise, settleRupees };
    });
}

/** Informational amounts must never prevent staff from opening checkout. */
export function tryAllocateFrames(frames: readonly Frame[]): FrameAllocation[] | undefined {
  try {
    return allocateFrames(frames);
  } catch {
    return undefined;
  }
}

export function settlementChanges(before: FrameAllocation[], after: FrameAllocation[], editedId: string): string[] {
  const previous = new Map(before.map((row, index) => [row.frame.id, { amount: row.settleRupees, number: index + 1 }]));
  return after.flatMap(({ frame, settleRupees }) => {
    const old = previous.get(frame.id);
    return frame.id !== editedId && old !== undefined && old.amount !== settleRupees
      ? ["Frame " + old.number + " · " + frame.loser + ": ₹" + old.amount + " → ₹" + settleRupees]
      : [];
  });
}
