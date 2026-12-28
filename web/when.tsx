import { useEffect, useState } from "react";

// Times and durations, in the clock of the device that shows them.
export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
export function day(at: number) {
  const date = new Date(at), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", ...(date.getFullYear() !== today.getFullYear() && { year: "numeric" }) });
}
export const when = (at: number) => `${day(at).replace(/^(Today|Yesterday)$/, d => d.toLowerCase())} ${clock(at)}`;

export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s < 600 && s % 60 ? ` ${s % 60} s` : ""}`;
  const minutes = Math.round(s / 60);
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return `${Math.round(minutes / 1440)} days`;
}
export function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(timer); }, []);
  return <>{duration(Date.now() - since)}</>;
}
export const bytes = (n: number) => n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`;

// [1, 2, 3, 7] becomes "Episodes 1–3, 7".
export function episodeList(numbers: number[]) {
  const eps = [...new Set(numbers)].sort((a, b) => a - b), parts: string[] = [];
  for (let i = 0; i < eps.length;) {
    let end = i;
    while (eps[end + 1] === eps[end] + 1) end++;
    parts.push(end > i ? `${eps[i]}–${eps[end]}` : `${eps[i]}`);
    i = end + 1;
  }
  return `Episode${eps.length === 1 ? "" : "s"} ${parts.slice(0, 8).join(", ")}${parts.length > 8 ? " and more" : ""}`;
}
