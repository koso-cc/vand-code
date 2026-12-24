import { IS_WINDOWS, isWeb } from "@/lib/platform";

export function supportsWindowsVandOperations(): boolean {
  return !isWeb && IS_WINDOWS;
}
