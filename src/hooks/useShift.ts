import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { closeShift, getCurrentShift, listClosedShifts, openShift } from "@/lib/shift";

export function useCurrentShift() {
  return useQuery({ queryKey: ["shift", "current"], queryFn: getCurrentShift });
}

export function useClosedShifts(userId: number | null) {
  return useQuery({ queryKey: ["shift", "closed", userId], queryFn: () => listClosedShifts(userId) });
}

export function useOpenShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (openingCash: number) => openShift(openingCash),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["shift"] }),
  });
}

export function useCloseShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ countedCash, note }: { countedCash: number; note: string }) => closeShift(countedCash, note),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["shift"] }),
  });
}
