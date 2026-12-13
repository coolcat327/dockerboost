// Use the browser's offset at the instant of packing, including daylight saving.
export function packingTime(now = new Date()) {
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60000).toISOString().slice(0, 19);
  const pad = value => String(value).padStart(2, '0');
  const minutes = Math.abs(offset);
  const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone || `UTC${zone}`;
  return [`packed_at=${local}${zone}`, `timezone=${name}`];
}
