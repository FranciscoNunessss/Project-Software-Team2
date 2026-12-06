import { useEffect, useState } from 'react';
import { weekOf } from '../../shared/calendar';
import type { HistoryPoint, Snapshot } from '../../shared/types';

export type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; snapshot: Snapshot; history: HistoryPoint[] };

/** Loads ./data/latest.json and ./data/history/index.json (relative to the page). */
export function useOkrData(): LoadState {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('./data/latest.json', { cache: 'no-cache' });
        if (!res.ok) throw new Error(`latest.json: HTTP ${res.status}`);
        const snapshot = (await res.json()) as Snapshot;
        let history: HistoryPoint[] = [];
        try {
          const h = await fetch('./data/history/index.json', { cache: 'no-cache' });
          if (h.ok) history = (await h.json()) as HistoryPoint[];
        } catch {
          /* history is optional */
        }
        if (!cancelled) setState({ kind: 'ready', snapshot, history });
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

/**
 * Last snapshot date of each semester week. Weeks are recomputed from the dates with the
 * current start date, so snapshots written before a calendar correction land in the right week.
 */
export function lastDateByWeek(history: HistoryPoint[], startDate: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const p of history) {
    const w = weekOf(p.date, startDate);
    const prev = out.get(w);
    if (!prev || p.date > prev) out.set(w, p.date);
  }
  return out;
}

export type WeekState =
  | { kind: 'idle' }
  | { kind: 'loading'; week: number }
  | { kind: 'error'; week: number; message: string }
  | { kind: 'ready'; week: number; snapshot: Snapshot };

/** Loads the full snapshot of a past week (./data/history/<date>.json) on demand. */
export function usePastWeek(current: Snapshot | null, week: number | null, dates: Map<number, string>): WeekState {
  const [state, setState] = useState<WeekState>({ kind: 'idle' });
  useEffect(() => {
    if (!current || week === null) {
      setState({ kind: 'idle' });
      return;
    }
    const date = dates.get(week);
    if (!date) {
      setState({ kind: 'error', week, message: 'no snapshot' });
      return;
    }
    let cancelled = false;
    setState({ kind: 'loading', week });
    (async () => {
      try {
        const res = await fetch(`./data/history/${date}.json`, { cache: 'force-cache' });
        if (!res.ok) throw new Error(`${date}.json: HTTP ${res.status}`);
        const old = (await res.json()) as Snapshot;
        // Show the old values on today's calendar (milestones, start date), at that week.
        const snapshot: Snapshot = { ...old, semester: { ...current.semester, currentWeek: week } };
        if (!cancelled) setState({ kind: 'ready', week, snapshot });
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', week, message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [current, week, dates]);
  return state;
}
