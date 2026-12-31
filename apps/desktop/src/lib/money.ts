/** An amount as typed ("75", "75,50", "1.250,00", "1,250.00") in cents; null if it is none. */
export function parseAmount(text: string): number | null {
  let value = text.replace(/[\s'’]/g, '');
  if (!value) return null;
  const last = Math.max(value.lastIndexOf(','), value.lastIndexOf('.'));
  if (value.includes(',') && value.includes('.')) {
    value = `${value.slice(0, last).replace(/[.,]/g, '')}.${value.slice(last + 1)}`;
  } else {
    value = value.replace(',', '.');
  }
  return /^\d+(\.\d*)?$|^\.\d+$/.test(value) ? Math.round(Number(value) * 100) : null;
}
