import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAllSettings, saveSettings, type SettingsMap } from "@/lib/settings";

export function useSettings() {
  return useQuery({ queryKey: ["settings", "all"], queryFn: getAllSettings });
}

export function useSaveSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (values: SettingsMap) => saveSettings(values),
    // Every settings query key starts with "settings" (currency, tax rate, all).
    onSuccess: () => client.invalidateQueries({ queryKey: ["settings"] }),
  });
}

export const isWindows = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
