import { IS_MAC, IS_WINDOWS, isWeb } from "@/lib/platform";

export function supportsNativeVandOperations(): boolean {
  return !isWeb && (IS_WINDOWS || IS_MAC);
}

/** Compatibility alias retained for existing feature callers and tests. */
export const supportsWindowsVandOperations = supportsNativeVandOperations;
