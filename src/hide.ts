// Wire speeds are feet per second. Each card's response interval is in whole minutes.
const cards = ['short', 'long', 'direction', 'street', 'business', 'feet', 'selfie', 'random'];
export interface HideRules {
  share: boolean;
  initial: number;
  final: number;
  minutes: Record<string, number>;
}

export function validHide(value: unknown): value is HideRules {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 4) return false;
  const { share, initial, final, minutes } = value as HideRules;
  return (
    typeof share === 'boolean' &&
    [initial, final].every((v) => Number.isFinite(v) && v >= 2 && v <= 200) &&
    !!minutes &&
    typeof minutes === 'object' &&
    Object.keys(minutes).length === cards.length &&
    cards.every((k) => Number.isSafeInteger(minutes[k]) && minutes[k]! >= 1 && minutes[k]! <= 1440)
  );
}
