/** Local-calendar day key (yyyymmdd) used for daily rollups. */
export const dateKey = (tMs: number) => {
  const d = new Date(tMs);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};
