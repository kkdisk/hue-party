/** 手機鎖屏和切到背景時的處理。 */

/** 讓螢幕保持亮著；瀏覽器不支援就算了。 */
export function keepAwake(): void {
  const lock = () => {
    if (document.visibilityState === 'visible') void navigator.wakeLock?.request('screen').catch(() => {});
  };
  document.addEventListener('visibilitychange', lock);
  lock();
}

/** 回到前景或恢復網路時，馬上確認連線還在不在。 */
export function onWake(run: () => void): void {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && run());
  addEventListener('online', run);
}
