// 振り返りの切り口（入った時間帯・曜日・保有時間・L/S）の行の名前と、集計の単位 → 切り口の 1 件（#500・#502）。
// AI に聞くの道具（chat-tools.ts）と、振り返りの「規律コストが集まっている所」（key-insight-view.ts）が共有する
import type { ReviewItem } from '../../../core/review';
import type { CutItem, HoldKey, HourKey, WeekdayKey } from '../../../core/review-cuts';
import type { Side } from '../../../core/trade';
import { type ReviewUnit, unitTrade } from './review-units';

/** 切り口の行の名前（日本時間の最初のエントリー・保有時間・向き） */
export const HOUR_NAME: Readonly<Record<HourKey, string>> = {
  h00: '0〜4 時',
  h04: '4〜8 時',
  h08: '8〜12 時',
  h12: '12〜16 時',
  h16: '16〜20 時',
  h20: '20〜24 時',
};
export const WEEKDAY_NAME: Readonly<Record<WeekdayKey, string>> = {
  mon: '月曜',
  tue: '火曜',
  wed: '水曜',
  thu: '木曜',
  fri: '金曜',
  sat: '土曜',
  sun: '日曜',
};
export const HOLD_NAME: Readonly<Record<HoldKey, string>> = {
  under1h: '1 時間未満',
  under4h: '1〜4 時間',
  under1d: '4〜24 時間',
  under5d: '1〜5 日',
  over5d: '5 日以上',
};
export const SIDE_NAME: Readonly<Record<Side, string>> = { L: 'L', S: 'S' };

/** 集計の単位 → 切り口の 1 件（両建てのまとまりは最初の本玉の入り・向きと、まとまりの決済の時刻） */
export function cutItemOf(u: ReviewUnit, item: ReviewItem): CutItem {
  const r = unitTrade(u).record;
  const first = r.entries[0];
  // オプションのポジションはエントリーの時刻が無ければ、いちばん早い足の時刻
  const legTimes = (r.legs ?? []).flatMap((l) =>
    l.entry.time === undefined ? [] : [l.entry.time],
  );
  const time = first?.time ?? (legTimes.length > 0 ? Math.min(...legTimes) : undefined);
  return {
    ...item,
    ...(time === undefined ? {} : { entryTime: time }),
    ...(first?.day === undefined ? {} : { entryDay: first.day }),
    ...(u.kind === 'trade' && r.exit.dateOnly === true ? { exitDateOnly: true } : {}),
    ...(r.side === undefined ? {} : { side: r.side }),
  };
}
