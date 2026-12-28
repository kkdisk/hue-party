/** 遊戲實驗室的題號：同一個號碼，全班會看到同一題。 */
export const MAX_NUMBER = 999;

/** 看得懂的題號就回傳整數，否則 null。 */
export function parseNumber(text: string): number | null {
  const n = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  return n >= 1 && n <= MAX_NUMBER ? n : null;
}
