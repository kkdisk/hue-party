/** 被中斷而且不會再重連時，給玩家看的說明。 */
import { CLOSE, MAX_GUESTS } from './wire';

export const CLOSED_TEXT: Record<number, string> = {
  [CLOSE.badRequest]: '中繼站看不懂這個請求，請重新整理。',
  [CLOSE.replaced]: '這個房間已經在另一個分頁開啟。',
  [CLOSE.full]: `房間滿了，最多 ${MAX_GUESTS} 台裝置加入。`,
  [CLOSE.kicked]: '房主把這台裝置移出房間了。',
  [CLOSE.idle]: '太久沒有動作，房間關閉了。',
  [CLOSE.gone]: '找不到這個房間，可能已經結束了。請房主再開一次。',
  [CLOSE.outdated]: '這個網頁不是最新版，請重新整理。',
  [CLOSE.tooFast]: '訊息送得太快，被中繼站中斷了。',
};
