import { useMemo } from "react";
import type { PlotAnimationOptions } from "gigaplot";

/**
 * Whether a plot animates its updates, as sent by the Python plots: true
 * for the default duration, or the duration in milliseconds.
 */
export type AnimationProp = boolean | number | null | undefined;

/** The plot option for an {@link AnimationProp}, stable while it is unchanged. */
export function useAnimationOptions(
  animation: AnimationProp,
): boolean | PlotAnimationOptions | undefined {
  return useMemo(
    () =>
      typeof animation === "number"
        ? { duration: animation }
        : (animation ?? undefined),
    [animation],
  );
}
