export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export const dayOf = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

export const dayAndTime = (iso: string) => `${dayOf(iso)}, ${timeOf(iso)}`;

/** "5:52 AM" for today, "Dec 26" for other days. */
export const recent = (iso: string) => (new Date(iso).toDateString() === new Date().toDateString() ? timeOf(iso) : dayOf(iso));

/** 412 minutes are "6 h 52 min". */
export function duration(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export const dollars = (amount: number) => `$${amount.toFixed(Number.isInteger(amount) ? 0 : 2)}`;

/** "a, b and c" */
export const listed = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
