"use client";
import { useCallback, useEffect, useRef, useState } from "react";
export function useResource<T>(url: string, pollMs: number | ((payload: T) => number) = 15_000) {
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [checked, setChecked] = useState<string | null>(null),
    [revision, setRevision] = useState(0),
    lastUrl = useRef("");
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    let active = true,
      busy = false;
    let nextPoll = 0;
    const controller = new AbortController();
    if (lastUrl.current !== url) {
      lastUrl.current = url;
      setData(null);
      setError("");
      setLoading(true);
      setChecked(null);
    }
    const load = async () => {
      if (!active || busy) return;
      const started = Date.now();
      busy = true;
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok)
          throw Error("Status unavailable. Retry the connection.");
        const payload = (await response.json()) as T;
        if (active) {
          nextPoll = started + (typeof pollMs === "function" ? pollMs(payload) : pollMs);
          setData(payload);
          setError("");
          setChecked(new Date().toISOString());
        }
      } catch (e) {
        if (active)
          setError(e instanceof Error ? e.message : "Connection unavailable");
      } finally {
        busy = false;
        if (active) setLoading(false);
      }
    };
    const focus = () => {
      if (!document.hidden) void load();
    };
    void load();
    // Focus, manual reload and a URL change always bypass the passive cadence.
    const timer = setInterval(() => {
      if (Date.now() >= nextPoll) focus();
    }, 15000);
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [url, revision, pollMs]);
  return { data, error, loading, checked, refresh };
}
