/** 連線測試的紀錄和文字結果。不含 IP 位址、房間代碼或任何密碼。 */

/** 每次加入在這個時間內連上才算成功；鎖屏後接回也用同一個標準。 */
export const LIMIT_MS = 15_000;
export const TRIALS = 10;

export interface Report {
  device: string;
  /** 和房主來回一趟的時間。 */
  rtt: number | null;
  drops: number;
  /** 最長連續連線時間。 */
  longest: number;
  /** 每次加入花的時間；null 是沒連上。 */
  trials: (number | null)[];
  /** 離開畫面（例如鎖屏）後再回來，花多久接回；null 是超過時限。 */
  resumes: (number | null)[];
}

export const emptyReport = (device: string): Report => ({
  device,
  rtt: null,
  drops: 0,
  longest: 0,
  trials: [],
  resumes: [],
});

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const times = (v: unknown): v is (number | null)[] =>
  Array.isArray(v) && v.length <= 200 && v.every((x) => x === null || isTime(x));

/** 檢查別台裝置送來的結果，格式不對就回傳 null。 */
export function parseReport(value: unknown): Report | null {
  if (typeof value !== 'object' || value === null) return null;
  const { device, rtt, drops, longest, trials, resumes } = value as Record<string, unknown>;
  if (typeof device !== 'string' || device.length > 20 || !(rtt === null || isTime(rtt))) return null;
  if (!isTime(drops) || !isTime(longest) || !times(trials) || !times(resumes)) return null;
  return { device, rtt, drops, longest, trials, resumes };
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} 秒`;
const duration = (ms: number): string => {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
};

function summary(list: (number | null)[]): string {
  const done = list.filter((ms) => ms !== null).sort((a, b) => a - b);
  const middle = done.length > 0 ? `，通常 ${seconds(done[Math.floor((done.length - 1) / 2)])}` : '';
  const worst = done.length > 1 ? `，最慢 ${seconds(done.at(-1)!)}` : '';
  return `成功 ${done.length}／${list.length} 次${middle}${worst}`;
}

export const reportLines = (r: Report): string[] => [
  `連續加入：${r.trials.length > 0 ? summary(r.trials) : '還沒測'}`,
  `維持連線：最長 ${duration(r.longest)}，中斷 ${r.drops} 次`,
  `離開後接回：${r.resumes.length > 0 ? summary(r.resumes) : '還沒測'}`,
  `來回一趟：${r.rtt === null ? '還沒測到' : `${Math.round(r.rtt)} 毫秒`}`,
];

export function reportText(venue: string, when: string, devices: { name: string; report: Report }[]): string {
  const blocks = devices.map(({ name, report }) =>
    [`【${name}】${report.device}`, ...reportLines(report).map((line) => `- ${line}`)].join('\n'),
  );
  return [`四色派對連線測試｜${venue}｜${when}`, ...blocks].join('\n\n');
}

/** 只分大類，夠用來對照測試表就好。 */
export function deviceKind(ua: string, touchPoints: number): string {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Windows/.test(ua)) return 'Windows 電腦';
  return /Macintosh/.test(ua) ? 'Mac' : '其他裝置';
}
